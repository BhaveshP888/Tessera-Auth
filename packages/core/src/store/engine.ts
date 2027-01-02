import { PasskeyUnlockConfigSchema } from '@tessera/schemas';
import type {
  ArchiveSnapshot,
  Bookmark,
  Collection,
  CollectionFolderKind,
  CreateBookmarkInput,
  CreateFeedSourceInput,
  EncryptedBlobRef,
  FeedMaxItems,
  FeedRetentionDays,
  FeedSource,
  FullArchiveMeta,
  LinkHealth,
  PasskeyUnlockConfig,
  ReaderContent,
  SyncDelta,
  Tag,
  UpdateBookmarkInput,
  VaultConfig,
  VaultUnlockMode,
  User,
  UserPreferences,
} from '@tessera/schemas';
import { sha256 } from '@noble/hashes/sha256';
import {
  base64ToUint8Array,
  buildDeltaAad,
  deriveRecordKey,
  generateMasterKey,
  getVaultUnlockMode,
  isVaultArgon2Config,
  sealRecord,
  uint8ArrayToBase64,
  uint8ArrayToHex,
  unsealRecord,
  deriveAuthAndEncryptionKeys,
  deriveAuthAndEncryptionKeysAsync,
  deriveAuthAndEncryptionKeysWithSaltAsync,
  buildAuthKdfSaltString,
  generateOpaqueKdfSalt,
  generateAccountRecoveryKey,
  deriveAccountRecoveryKeys,
  wrapMasterKeyWithRecoveryKey,
  unwrapMasterKeyWithRecoveryKey,
  serializeAccountEmergencyKit,
  wrapMasterKey,
  unwrapMasterKey,
  createVaultRecoveryKit,
  decryptVaultRecoveryKit,
  serializeVaultRecoveryKit,
  unwrapPasskeyVaultKey,
} from '../crypto/index.js';
import { isSafeEmbeddedImageDataUri } from '../bookmarks/media-type.js';
import { VaultSessionManager } from '../crypto/vault-session.js';
import {
  captureReaderContent,
  type CapturePageOptions,
} from '../reader/content.js';
import {
  addHighlightToList,
  updateHighlightInList,
  removeHighlightFromList,
  type AddHighlightInput,
  type UpdateHighlightInput,
} from '../reader/highlights.js';
import {
  applyLinkHealthResult,
  captureArchiveForUrl,
  checkLinkHealth,
} from '../archive/archive.js';
import {
  createDefaultArchiveBlobStore,
  type IArchiveBlobStore,
} from '../archive/idb-archive-store.js';
import {
  decryptFullArchiveHtml,
  encryptFullArchiveHtml,
} from '../archive/snapshot-codec.js';
import { sanitizeArchivedHtml } from '../archive/snapshot-serializer.js';
import { mergeDuplicateBookmarkRecords } from '../archive/duplicates.js';
import {
  pullEncryptedGistBackup,
  pushEncryptedGistBackup,
  type GistConfig,
} from '../backup/gist-backup.js';
import {
  createDefaultFeedItemStore,
  type IFeedItemStore,
} from '../rss/idb-feed-store.js';
import { capReadEntryKeys } from '../rss/retention.js';
import { MutationLog, VAULT_CONFIG_ENTITY_ID, USER_PREFS_ENTITY_ID } from './mutation-log.js';
import {
  deriveBookmarkIdFromKey,
  deriveCollectionId,
  deriveFeedSourceId,
  deriveIdempotentDeltaId,
  deriveTagId,
} from './entity-ids.js';
import { normalizeCollectionIcon } from './collection-icons.js';
import { RelayHttpTransport, type SyncTransport } from '../sync/transport.js';

export type { GistConfig, VaultConfig, User };

export type VaultUnlockResult =
  | { success: true }
  | { success: false; error: string; remainingAttempts?: number; wiped: boolean };

export interface HighlightMutationResult {
  success: boolean;
  bookmark?: Bookmark;
  error?: string;
}

export interface ReaderCaptureResult {
  success: boolean;
  bookmark?: Bookmark;
  error?: string;
}

export interface LinkHealthMutationResult {
  success: boolean;
  bookmark?: Bookmark;
  linkHealth?: LinkHealth;
  error?: string;
}

export interface DuplicateMergeResult {
  success: boolean;
  bookmark?: Bookmark;
  mergedIds?: string[];
  error?: string;
}

export const DEFAULT_VAULT_CONFIG: VaultConfig = {
  isConfigured: false,
  pinSalt: '',
  pinHash: '',
  wipeAfterAttempts: 5,
  failedAttempts: 0,
  isSyncEnabled: false,
  encryptedVaultKeyWithPin: '',
  autoLockTimeoutMinutes: 5,
};

/**
 * Returns the first-party favicon location for a bookmarked page.
 * Never points at a third-party favicon service.
 */
export function getOriginFaviconUrl(pageUrl: string): string {
  try {
    const parsed = new URL(pageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (isPrivateOrLocalHost(parsed.origin)) {
      return '';
    }
    return new URL('/favicon.ico', parsed.origin).toString();
  } catch {
    return '';
  }
}

/**
 * Detects favicon URLs that would leak bookmark domains to a third-party
 * favicon service (for example, Google's S2 favicon endpoint).
 */
export function isThirdPartyFaviconUrl(rawUrl: string | undefined | null): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isGoogleHost = /(^|\.)google\.[a-z.]+$/.test(host);
    return isGoogleHost && parsed.pathname.startsWith('/s2/favicons');
  } catch {
    return false;
  }
}

/**
 * Returns the normalized URL when it uses `http:` or `https:`, or `''` otherwise.
 * Prevents `javascript:`, `data:`, and `vbscript:` links from rendering or opening.
 */
export function safeHttpUrl(rawUrl: string | undefined | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Returns true when a URL targets loopback, `.local`, or RFC1918/link-local private
 * network hosts. Fetching favicons from those hosts from a public HTTPS web app
 * triggers Chromium/Brave's scary "Access other apps and services on this device" prompt.
 */
export function isPrivateOrLocalHost(rawUrl: string | undefined | null): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (!host) return false;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      host.startsWith('::ffff:') ||
      host.startsWith('fe80:') ||
      (host.includes(':') && /^f[cd][0-9a-f]{2}:/i.test(host))
    ) {
      return true;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 127 || a === 10 || a === 0) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Replaces third-party favicon service URLs with the bookmark's own origin
 * favicon, rejects non-HTTP(S) schemes, and drops loopback/LAN favicon URLs so
 * browsers never prompt for Local Network Access permission.
 */
export function sanitizeFaviconUrl(
  rawUrl: string | undefined | null,
  pageUrl: string,
): string {
  const safe = safeHttpUrl(rawUrl);
  if (!safe) return '';
  if (isPrivateOrLocalHost(safe)) return '';
  if (isThirdPartyFaviconUrl(safe)) {
    return isPrivateOrLocalHost(pageUrl) ? '' : getOriginFaviconUrl(pageUrl);
  }
  return safe;
}

export const COLLECTION_PALETTE = [
  '#38bdf8', // Sky Blue
  '#f59e0b', // Amber
  '#ec4899', // Pink / Rose
  '#10b981', // Emerald
  '#a855f7', // Violet
  '#f97316', // Orange
  '#06b6d4', // Teal
  '#6366f1', // Indigo
  '#ef4444', // Coral / Red
  '#14b8a6', // Turquoise
  '#eab308', // Yellow
  '#d946ef', // Fuchsia
];

export function getCollectionColor(collectionNameOrId: string, customColor?: string): string {
  if (
    customColor &&
    customColor.startsWith('#') &&
    customColor !== '#1e3a5f' &&
    customColor !== '#1e293b' &&
    customColor !== '#0f172a' &&
    customColor !== '#000000'
  ) {
    return customColor;
  }
  const key = (collectionNameOrId || '').trim().toLowerCase();
  if (!key) return COLLECTION_PALETTE[0]!;

  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % COLLECTION_PALETTE.length;
  return COLLECTION_PALETTE[idx]!;
}

export interface CollectionTreeNode {
  collection: Collection;
  depth: number;
  children: CollectionTreeNode[];
}

/**
 * Returns all descendant collection ids (excluding the root itself).
 * Guards against cycles in corrupted/imported data.
 */
export function getCollectionDescendantIds(collections: Collection[], rootId: string): string[] {
  const descendants: string[] = [];
  const visited = new Set<string>([rootId]);
  const queue: string[] = [rootId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const col of collections) {
      if (col.parentId === current && !visited.has(col.id)) {
        visited.add(col.id);
        descendants.push(col.id);
        queue.push(col.id);
      }
    }
  }

  return descendants;
}

/**
 * Builds an ordered forest from a flat list of collections (parentId links).
 * Orphans are surfaced at the root so no collection ever becomes invisible.
 */
export function buildCollectionTree(collections: Collection[]): CollectionTreeNode[] {
  const sorted = [...collections].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
  );
  const ids = new Set(sorted.map((c) => c.id));
  const childrenByParent = new Map<string | null, Collection[]>();

  for (const col of sorted) {
    const parentId = col.parentId && ids.has(col.parentId) ? col.parentId : null;
    const list = childrenByParent.get(parentId) || [];
    list.push(col);
    childrenByParent.set(parentId, list);
  }

  const build = (parentId: string | null, depth: number, visited: Set<string>): CollectionTreeNode[] => {
    const nodes: CollectionTreeNode[] = [];
    for (const collection of childrenByParent.get(parentId) || []) {
      if (visited.has(collection.id)) continue;
      visited.add(collection.id);
      nodes.push({
        collection,
        depth,
        children: build(collection.id, depth + 1, visited),
      });
    }
    return nodes;
  };

  const visited = new Set<string>();
  const nodes = build(null, 0, visited);
  // Surface any collections trapped in a parentId cycle at root so none become invisible.
  for (const col of sorted) {
    if (!visited.has(col.id)) {
      visited.add(col.id);
      nodes.push({
        collection: col,
        depth: 0,
        children: build(col.id, 1, visited),
      });
    }
  }
  return nodes;
}

export interface IStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

export class MemoryStorageAdapter implements IStorageAdapter {
  private store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) || null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
}

export class BrowserLocalStorageAdapter implements IStorageAdapter {
  getItem(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  setItem(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }
  removeItem(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {}
  }
  clear(): void {
    try {
      localStorage.clear();
    } catch {}
  }
}

const SYNC_PUSH_MAX_COUNT = 500;
const SYNC_PUSH_MAX_BYTES = 2 * 1024 * 1024;
const SYNC_PULL_MAX_PAGES = 500;
const RECENT_PUSHED_IDS_LIMIT = 1500;
const PENDING_PERSIST_INTERVAL_MS = 2000;
const SYNC_LOCK_NAME = 'tessera-sync-lock';

export interface LocalStoreEngineOptions {
  storage?: IStorageAdapter;
  prefix?: string;
  deviceId?: string;
  syncServerUrl?: string;
  fetchFn?: typeof fetch;
  syncTransport?: SyncTransport;
  clientVersion?: string;
  onSnapshotReset?: (info: { snapshotKey?: string; snapshotSeq?: number }) => Promise<void> | void;
  /**
   * Store bookmarks individually (`bm_<id>` + `bm_index`) for O(1) incremental writes
   * in IndexedDB instead of rewriting the entire bookmark array on every edit.
   */
  perRecordBookmarks?: boolean;
  /** Optional binary archive store (defaults to dedicated IndexedDB 'tessera_archives_v1'). */
  archiveBlobStore?: IArchiveBlobStore;
  /** Optional local RSS feed item store (defaults to dedicated IndexedDB 'tessera_rss_v1'). */
  feedItemStore?: IFeedItemStore;
}

export interface FullBackupPayload {
  version: number;
  exportedAt: string;
  deviceId: string;
  masterKey?: string;
  bookmarks: Bookmark[];
  collections: Collection[];
  tags: Tag[];
  feedSources?: FeedSource[];
  tombstones: Record<string, string>;
  vaultConfig?: VaultConfig;
  userPreferences?: UserPreferences;
}

export interface ExportBackupOptions {
  /** Include masterKey, vaultConfig, and sealed Private Vault items (use for encrypted backups only). */
  includeSecretsAndVault?: boolean;
  /** When includeSecretsAndVault is false, optionally include sealed Private Vault items (still omits masterKey and vaultConfig). */
  includeVault?: boolean;
}

/**
 * LocalStoreEngine is the primary local storage and state management deep module.
 * Delegates causality, cryptographic sealing, and conflict resolution to MutationLog,
 * and delegates cloud networking to SyncTransport.
 */
export class LocalStoreEngine {
  private storage: IStorageAdapter;
  private prefix: string;
  private deviceId: string;
  private masterKeyBase64: string = '';
  private masterKey: Uint8Array;

  private bookmarks: Bookmark[] = [];
  private tags: Tag[] = [];
  private collections: Collection[] = [];
  private feedSources: FeedSource[] = [];
  private pendingDeltas: SyncDelta[] = [];
  private deferredVaultDeltas: SyncDelta[] = [];
  private deadLetterCount = 0;
  private syncCursor = 0;
  private lastServerLatestSeq: number | null = null;
  private lastSyncedAt: string | null = null;
  private lastCompactedSeq = 0;
  private isCompacting = false;
  private compactionCooldownUntil = 0;
  private hasCompletedInitialPull = false;
  private recentPushedIds: string[] = [];
  private recentPushedSet = new Set<string>();
  private isSyncing = false;
  private accountEpoch = 0;

  private readonly mutationLog: MutationLog;
  private readonly relayTransport: RelayHttpTransport;
  private readonly hasCustomFetch: boolean;
  private customTransport?: SyncTransport;
  private onSnapshotReset?: (info: { snapshotKey?: string; snapshotSeq?: number }) => Promise<void> | void;
  private readonly perRecordBookmarks: boolean;
  private readonly archiveBlobStore: IArchiveBlobStore;
  private readonly feedItemStore: IFeedItemStore;
  private persistedBookmarkIds = new Set<string>();
  private sealedVaultEnvelopes = new Map<string, { signature: string; envelope: Record<string, unknown> }>();

  private gistConfig: GistConfig = {
    token: '',
    gistId: null,
    autoSync: false,
    lastSyncAt: null,
    lastError: null,
  };
  private gistDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  private vaultConfig: VaultConfig = { ...DEFAULT_VAULT_CONFIG };
  private userPreferences: UserPreferences = {};
  private autoLockTimer: ReturnType<typeof setTimeout> | null = null;
  private isUnlockingVault = false;
  private vaultConfigGeneration = 0;
  private authToken: string | null = null;
  private authUser: User | null = null;

  public readonly vaultSession = new VaultSessionManager();
  private subscribers = new Set<() => void>();
  private lastPersistedJson = new Map<string, string>();

  constructor(options: LocalStoreEngineOptions = {}) {
    this.storage =
      options.storage ||
      (typeof window !== 'undefined'
        ? new BrowserLocalStorageAdapter()
        : new MemoryStorageAdapter());
    this.prefix = options.prefix || 'tessera_v1_';

    const serverUrl = (options.syncServerUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
    this.relayTransport = new RelayHttpTransport(serverUrl, options.fetchFn, options.clientVersion);
    this.hasCustomFetch = Boolean(options.fetchFn);
    this.customTransport = options.syncTransport;
    this.onSnapshotReset = options.onSnapshotReset;
    this.perRecordBookmarks = Boolean(options.perRecordBookmarks);
    this.archiveBlobStore = options.archiveBlobStore || createDefaultArchiveBlobStore();
    this.feedItemStore = options.feedItemStore || createDefaultFeedItemStore();

    // 1. Device ID
    const savedDeviceId = this.storage.getItem(`${this.prefix}deviceId`);
    if (savedDeviceId) {
      this.deviceId = savedDeviceId;
    } else {
      this.deviceId = options.deviceId || `device-${crypto.randomUUID().slice(0, 8)}`;
      this.storage.setItem(`${this.prefix}deviceId`, this.deviceId);
    }

    // 2. Master Key
    const savedKey = this.storage.getItem(`${this.prefix}masterKey`);
    if (savedKey) {
      this.masterKeyBase64 = savedKey;
      this.masterKey = base64ToUint8Array(savedKey);
    } else {
      const generated = generateMasterKey();
      this.masterKey = generated;
      this.masterKeyBase64 = uint8ArrayToBase64(generated);
      this.storage.setItem(`${this.prefix}masterKey`, this.masterKeyBase64);
    }

    // 3. Load persisted entities & initialize MutationLog (with monotonic HLC + persisted tombstone clocks)
    const initialTombstones = this.safeJsonParse<Record<string, string>>('deletedTombstones', {});
    const initialTombstoneClocks = this.safeJsonParse<
      Record<string, { physical: number; logical: number; deviceId: string }>
    >('deletedTombstoneClocks', {});
    const initialPurgedClocks = this.safeJsonParse<
      Record<string, { physical: number; logical: number; deviceId: string }>
    >('deletedPurgedClocks', {});
    const initialHlc = this.safeJsonParse<{ physical: number; logical: number; deviceId: string } | undefined>(
      'lastHlc',
      undefined,
    );
    this.mutationLog = new MutationLog(
      initialTombstones,
      initialHlc,
      this.deviceId,
      initialTombstoneClocks,
      initialPurgedClocks,
    );
    this.loadPersistedState();

    // 4. Restore Auth State
    const savedToken = this.storage.getItem(`${this.prefix}authToken`);
    if (savedToken) {
      this.authToken = savedToken;
      this.relayTransport.setAuthToken(savedToken);
    }
    this.authUser = this.safeJsonParse<User | null>('authUser', null);
  }

  private safeJsonParse<T>(key: string, fallback: T): T {
    try {
      const raw = this.storage.getItem(`${this.prefix}${key}`);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  private loadRawBookmarksFromStorage(): any[] {
    if (this.perRecordBookmarks) {
      const indexRaw = this.storage.getItem(`${this.prefix}bm_index`);
      if (indexRaw) {
        try {
          const ids = JSON.parse(indexRaw);
          if (Array.isArray(ids)) {
            const items: any[] = [];
            for (const id of ids) {
              if (typeof id !== 'string') continue;
              const rawItem = this.storage.getItem(`${this.prefix}bm_${id}`);
              if (!rawItem) continue;
              try {
                items.push(JSON.parse(rawItem));
                this.persistedBookmarkIds.add(id);
              } catch {
                // Skip corrupted individual record without losing the rest of the library.
              }
            }
            return items;
          }
        } catch {
          // Fall through to legacy array key if index is corrupted.
        }
      }
    }
    const rawBookmarks = this.safeJsonParse<any[]>('bookmarks', []);
    return Array.isArray(rawBookmarks) ? rawBookmarks : [];
  }

  private loadPersistedState(): void {
    const rawBookmarks = this.loadRawBookmarksFromStorage();
    this.bookmarks = Array.isArray(rawBookmarks)
      ? rawBookmarks
          .filter((b) => {
            // Discard corrupted empty placeholders without url or ciphertext
            if (
              b?.isVault &&
              !b?.url &&
              (!b?.ciphertext || !b?.nonce) &&
              b?.title === 'Locked Vault Item'
            ) {
              return false;
            }
            return true;
          })
          .map((b) => {
            if (b?.isVault) {
              if (b.ciphertext && b.nonce) {
                return {
                  id: b.id,
                  url: '',
                  title: 'Locked Vault Item',
                  description: '',
                  notes: '',
                  faviconUrl: '',
                  previewImageUrl: '',
                  tags: [],
                  collectionId: b.collectionId || null,
                  isVault: true,
                  isArchived: Boolean(b.isArchived),
                  isFavorite: Boolean(b.isFavorite),
                  isPinned: Boolean(b.isPinned),
                  createdAt: b.createdAt || new Date().toISOString(),
                  updatedAt: b.updatedAt || new Date().toISOString(),
                  deletedAt: typeof b.deletedAt === 'string' ? b.deletedAt : null,
                  versionClock: b?.versionClock && typeof b.versionClock === 'object' ? b.versionClock : {},
                  ciphertext: b.ciphertext,
                  nonce: b.nonce,
                };
              }
              // If stored in legacy unmasked format, retain fields
              return {
                ...b,
                versionClock:
                  b?.versionClock && typeof b.versionClock === 'object' ? b.versionClock : {},
              };
            }
            return {
              ...b,
              faviconUrl: sanitizeFaviconUrl(b?.faviconUrl, b?.url || ''),
              versionClock:
                b?.versionClock && typeof b.versionClock === 'object' ? b.versionClock : {},
            };
          })
      : [];
    this.tags = this.safeJsonParse<Tag[]>('tags', []);
    this.collections = this.safeJsonParse<Collection[]>('collections', []);
    this.feedSources = this.safeJsonParse<FeedSource[]>('feedSources', []);
    this.pendingDeltas = this.safeJsonParse<SyncDelta[]>('pendingDeltas', []);
    this.deferredVaultDeltas = this.safeJsonParse<SyncDelta[]>('deferredVaultDeltas', []);
    const rawDeadLetters = this.safeJsonParse<SyncDelta[]>('deadLetterDeltas', []);
    this.deadLetterCount = Array.isArray(rawDeadLetters) ? rawDeadLetters.length : 0;
    this.vaultConfig = this.safeJsonParse<VaultConfig>('vaultConfig', {
      ...DEFAULT_VAULT_CONFIG,
    });
    this.userPreferences = this.safeJsonParse<UserPreferences>('userPreferences', {});
    const rawCursor = this.safeJsonParse<number>('syncCursor', 0);
    this.syncCursor =
      typeof rawCursor === 'number' && Number.isFinite(rawCursor) && rawCursor >= 0
        ? Math.floor(rawCursor)
        : 0;
    const rawLastSyncedAt = this.safeJsonParse<string | null>('lastSyncedAt', null);
    this.lastSyncedAt = typeof rawLastSyncedAt === 'string' && rawLastSyncedAt.length > 0
      ? rawLastSyncedAt
      : null;
    const rawCompacted = this.safeJsonParse<number>('lastCompactedSeq', 0);
    this.lastCompactedSeq =
      typeof rawCompacted === 'number' && Number.isFinite(rawCompacted) && rawCompacted >= 0
        ? Math.floor(rawCompacted)
        : 0;
    const rawInitialPull = this.safeJsonParse<boolean>('hasCompletedInitialPull', false);
    this.hasCompletedInitialPull =
      Boolean(rawInitialPull) || this.syncCursor > 0 || Boolean(this.vaultConfig.isConfigured);
    const rawRecentIds = this.safeJsonParse<string[]>('recentPushedIds', []);
    if (Array.isArray(rawRecentIds)) {
      this.recentPushedIds = rawRecentIds
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .slice(-RECENT_PUSHED_IDS_LIMIT);
      this.recentPushedSet = new Set(this.recentPushedIds);
    }
    this.gistConfig = this.safeJsonParse<GistConfig>('gistConfig', {
      token: '',
      gistId: null,
      autoSync: false,
      lastSyncAt: null,
      lastError: null,
    });
  }

  private computeVaultSignature(b: Bookmark): string {
    const rest: Record<string, unknown> = { ...(b as unknown as Record<string, unknown>) };
    delete rest['ciphertext'];
    delete rest['nonce'];
    const payload = JSON.stringify(rest);
    return uint8ArrayToHex(sha256(new TextEncoder().encode(payload)));
  }

  private serializeBookmarkForStorage(b: Bookmark, isVaultUnlocked: boolean): Record<string, unknown> {
    if (b.isVault) {
      if (isVaultUnlocked && b.title !== 'Locked Vault Item') {
        const signature = `${this.vaultSession.getKeyEpoch()}:${this.computeVaultSignature(b)}`;
        const cached = this.sealedVaultEnvelopes.get(b.id);
        if (cached && cached.signature === signature) {
          return cached.envelope;
        }
        try {
          const sealed = this.vaultSession.seal(b);
          const envelope: Record<string, unknown> = {
            id: b.id,
            isVault: true,
            ciphertext: sealed.ciphertext,
            nonce: sealed.nonce,
            createdAt: b.createdAt,
            updatedAt: b.updatedAt,
            deletedAt: b.deletedAt || null,
            isPinned: Boolean(b.isPinned),
            isFavorite: Boolean(b.isFavorite),
            isArchived: Boolean(b.isArchived),
            collectionId: b.collectionId || null,
            versionClock: b.versionClock || {},
          };
          this.sealedVaultEnvelopes.set(b.id, { signature, envelope });
          return envelope;
        } catch {
          // Only fall back to existing sealed ciphertext; never write plaintext vault items.
        }
      }
      if ((b as any).ciphertext && (b as any).nonce) {
        return {
          id: b.id,
          isVault: true,
          ciphertext: (b as any).ciphertext,
          nonce: (b as any).nonce,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
          deletedAt: b.deletedAt || null,
          isPinned: Boolean(b.isPinned),
          isFavorite: Boolean(b.isFavorite),
          isArchived: Boolean(b.isArchived),
          collectionId: b.collectionId || null,
          versionClock: b.versionClock || {},
        };
      }
      throw new Error(`Refusing to persist unsealed Private Vault bookmark (${b.id}).`);
    }
    return b as unknown as Record<string, unknown>;
  }

  private persistBookmarks(changedIds?: ReadonlyArray<string>): void {
    const isVaultUnlocked = this.vaultSession.isUnlocked();

    if (this.perRecordBookmarks) {
      const nextIds = new Set(this.bookmarks.map((b) => b.id));
      const bookmarkById = new Map(this.bookmarks.map((b) => [b.id, b]));
      const needsFullMigration = this.persistedBookmarkIds.size === 0 && this.bookmarks.length > 0;
      const idsToWrite =
        !changedIds || changedIds.length === 0 || needsFullMigration
          ? Array.from(nextIds)
          : changedIds;

      for (const id of idsToWrite) {
        const bookmark = bookmarkById.get(id);
        if (!bookmark) continue;
        const serialized = this.serializeBookmarkForStorage(bookmark, isVaultUnlocked);
        this.storage.setItem(`${this.prefix}bm_${id}`, JSON.stringify(serialized));
      }

      let indexChanged = needsFullMigration || nextIds.size !== this.persistedBookmarkIds.size;
      for (const oldId of Array.from(this.persistedBookmarkIds)) {
        if (!nextIds.has(oldId)) {
          this.storage.removeItem(`${this.prefix}bm_${oldId}`);
          this.sealedVaultEnvelopes.delete(oldId);
          indexChanged = true;
        }
      }
      if (indexChanged) {
        this.storage.setItem(`${this.prefix}bm_index`, JSON.stringify(Array.from(nextIds)));
        // Drop legacy monolithic array only after EVERY per-record entry and index are written.
        this.storage.removeItem(`${this.prefix}bookmarks`);
      }
      this.persistedBookmarkIds = nextIds;
      return;
    }

    const serialized = this.bookmarks.map((b) =>
      this.serializeBookmarkForStorage(b, isVaultUnlocked),
    );
    this.persist('bookmarks', serialized);
  }

  // --- Private Vault Seam ---

  public getVaultConfig(): VaultConfig {
    return { ...this.vaultConfig };
  }

  public isVaultUnlocked(): boolean {
    return this.vaultSession.isUnlocked();
  }

  private armAutoLockTimer(): void {
    this.clearAutoLockTimer();
    const minutes = this.vaultConfig.autoLockTimeoutMinutes || 5;
    if (minutes > 0) {
      this.autoLockTimer = setTimeout(() => {
        this.lockVault();
      }, minutes * 60 * 1000);
    }
  }

  private clearAutoLockTimer(): void {
    if (this.autoLockTimer) {
      clearTimeout(this.autoLockTimer);
      this.autoLockTimer = null;
    }
  }

  private unsealVaultBookmarksInMemory(): void {
    const vaultKey = this.vaultSession.getVaultMasterKey();

    this.bookmarks = this.bookmarks.map((b) => {
      if (b.isVault) {
        // 1. Primary unseal: from bookmark envelope ciphertext
        if ((b as any).ciphertext && (b as any).nonce) {
          const unsealed = this.vaultSession.unseal(
            (b as any).ciphertext,
            (b as any).nonce,
            b.id,
          );
          if (unsealed) {
            return {
              ...unsealed,
              isVault: true,
              isPinned: b.isPinned ?? unsealed.isPinned,
              isFavorite: b.isFavorite ?? unsealed.isFavorite,
              isArchived: b.isArchived ?? unsealed.isArchived,
              collectionId: b.collectionId ?? unsealed.collectionId,
              ciphertext: (b as any).ciphertext,
              nonce: (b as any).nonce,
            };
          }
        }

        // 2. Recovery unseal: if title is 'Locked Vault Item' or URL missing, look up sync delta
        if ((!b.url || b.title === 'Locked Vault Item') && vaultKey) {
          const matchingDelta = this.pendingDeltas.find((d) => d.entityId === b.id);
          if (matchingDelta) {
            try {
              const recordKey = deriveRecordKey(vaultKey, b.id);
              const unsealed = unsealRecord<Bookmark>(
                recordKey,
                matchingDelta.ciphertext,
                matchingDelta.nonce,
                buildDeltaAad(matchingDelta.entityType, matchingDelta.entityId),
              );
              if (unsealed?.data) {
                return {
                  ...unsealed.data,
                  isVault: true,
                  isPinned: b.isPinned ?? unsealed.data.isPinned,
                  isFavorite: b.isFavorite ?? unsealed.data.isFavorite,
                  isArchived: b.isArchived ?? unsealed.data.isArchived,
                  collectionId: b.collectionId ?? unsealed.data.collectionId,
                  ciphertext: matchingDelta.ciphertext,
                  nonce: matchingDelta.nonce,
                };
              }
            } catch {}

            try {
              const masterRecordKey = deriveRecordKey(this.masterKey, b.id);
              const unsealed = unsealRecord<Bookmark>(
                masterRecordKey,
                matchingDelta.ciphertext,
                matchingDelta.nonce,
                buildDeltaAad(matchingDelta.entityType, matchingDelta.entityId),
              );
              if (unsealed?.data) {
                return {
                  ...unsealed.data,
                  isVault: true,
                  isPinned: b.isPinned ?? unsealed.data.isPinned,
                  isFavorite: b.isFavorite ?? unsealed.data.isFavorite,
                  isArchived: b.isArchived ?? unsealed.data.isArchived,
                  collectionId: b.collectionId ?? unsealed.data.collectionId,
                  ciphertext: matchingDelta.ciphertext,
                  nonce: matchingDelta.nonce,
                };
              }
            } catch {}
          }
        }
      }
      return b;
    });

    // Discard any remaining unrecoverable corrupted items that have no URL and no ciphertext
    this.bookmarks = this.bookmarks.filter(
      (b) => !(b.isVault && !b.url && b.title === 'Locked Vault Item' && !(b as any).ciphertext),
    );

    this.replayDeferredVaultDeltas();
    this.persistBookmarks();
  }

  private replayDeferredVaultDeltas(allowLockedNonVault = false): void {
    if (this.deferredVaultDeltas.length === 0) return;
    const vaultKey = this.vaultSession.isUnlocked()
      ? this.vaultSession.getVaultMasterKey()
      : null;
    if (!vaultKey && !allowLockedNonVault) return;

    const MAX_REPLAY_PASSES = 3;
    const initialDeferredLen = this.deferredVaultDeltas.length;
    const prevBookmarkCount = this.bookmarks.length;
    const changedBookmarkIds = new Set<string>();
    let changed = false;
    let prefsChanged = false;
    for (let pass = 0; pass < MAX_REPLAY_PASSES; pass++) {
      if (this.deferredVaultDeltas.length === 0) break;
      const prevLen = this.deferredVaultDeltas.length;
      // Replay full entity deltas before bookmark_patch deltas so patches see their base record.
      const orderedDeltas = [
        ...this.deferredVaultDeltas.filter((d) => d.entityType !== 'bookmark_patch'),
        ...this.deferredVaultDeltas.filter((d) => d.entityType === 'bookmark_patch'),
      ];
      const result = this.mutationLog.reconcileRemoteDeltas({
        deltas: orderedDeltas,
        localBookmarks: this.bookmarks,
        localCollections: this.collections,
        localTags: this.tags,
        localFeedSources: this.feedSources,
        localVaultConfigUpdatedAt: this.vaultConfig.updatedAt,
        localVaultConfigHlc: this.vaultConfig.hlc,
        localUserPrefsUpdatedAt: this.userPreferences.updatedAt,
        localUserPrefsHlc: this.userPreferences.hlc,
        evictUndecryptable: Boolean(vaultKey),
        masterKey: this.masterKey,
        vaultMasterKey: vaultKey,
        deviceId: this.deviceId,
      });

      this.bookmarks = result.updatedBookmarks;
      this.collections = result.updatedCollections;
      this.tags = result.updatedTags;
      this.feedSources = result.updatedFeedSources;
      for (const deletedId of result.deletedFeedSourceIds) {
        void this.feedItemStore.deleteFeed(deletedId).catch(() => {});
      }
      if (result.updatedVaultConfig) {
        this.applyRemoteVaultConfig(result.updatedVaultConfig);
      }
      if (result.updatedUserPreferences) {
        this.userPreferences = { ...result.updatedUserPreferences };
        prefsChanged = true;
      }
      if (result.changedBookmarkIds) {
        for (const id of result.changedBookmarkIds) {
          changedBookmarkIds.add(id);
        }
      }
      this.deferredVaultDeltas = result.deferredVaultDeltas;
      if (result.pulledCount > 0) changed = true;
      if (this.deferredVaultDeltas.length >= prevLen) break;
    }

    if (changed) {
      if (changedBookmarkIds.size > 0) {
        this.persistBookmarks(Array.from(changedBookmarkIds));
      } else if (this.bookmarks.length !== prevBookmarkCount) {
        this.persistBookmarks();
      }
      this.persist('collections', this.collections);
      this.persist('tags', this.tags);
      this.persist('feedSources', this.feedSources);
      if (prefsChanged) {
        this.persist('userPreferences', this.userPreferences);
      }
      this.persistTombstones();
      this.persist('lastHlc', this.mutationLog.getHlc());
    }
    if (changed || !allowLockedNonVault || this.deferredVaultDeltas.length !== initialDeferredLen) {
      this.persist('deferredVaultDeltas', this.deferredVaultDeltas);
    }
  }

  private queueVaultConfigSync(): void {
    const now = new Date().toISOString();
    this.vaultConfig = {
      ...this.vaultConfig,
      updatedAt: now,
    };
    this.persist('vaultConfig', this.vaultConfig);
    const delta = this.mutationLog.recordVaultConfigMutation({
      vaultConfig: this.vaultConfig,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    // Retain the stamped HLC locally so skewed peers cannot overwrite newer local vault state.
    this.vaultConfig = {
      ...this.vaultConfig,
      updatedAt: delta.createdAt,
      hlc: this.mutationLog.getHlc(),
    };
    this.persist('vaultConfig', this.vaultConfig);
    this.persist('lastHlc', this.mutationLog.getHlc());
    // Replace any older unsent vault_config delta so pushes stay compact.
    this.pendingDeltas = [
      ...this.pendingDeltas.filter((d) => d.entityType !== 'vault_config'),
      delta,
    ];
    this.persist('pendingDeltas', this.pendingDeltas);
  }

  public getUserPreferences(): UserPreferences {
    return { ...this.userPreferences };
  }

  public updateUserPreferences(
    patch: Omit<UserPreferences, 'updatedAt' | 'hlc'>,
  ): UserPreferences {
    const merged: UserPreferences = {
      ...this.userPreferences,
      ...patch,
    };
    const delta = this.mutationLog.recordUserPreferencesMutation({
      preferences: merged,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    this.userPreferences = {
      ...merged,
      updatedAt: delta.createdAt,
      hlc: this.mutationLog.getHlc(),
    };
    this.persist('userPreferences', this.userPreferences);
    this.persist('lastHlc', this.mutationLog.getHlc());
    if (this.authToken) {
      this.pendingDeltas = [
        ...this.pendingDeltas.filter((d) => d.entityType !== 'user_prefs'),
        delta,
      ];
      this.persist('pendingDeltas', this.pendingDeltas);
    }
    this.notify();
    return { ...this.userPreferences };
  }

  private applyRemoteVaultConfig(incoming: VaultConfig): void {
    const previousKey = this.vaultConfig.encryptedVaultKeyWithPin;
    const wasConfigured = this.vaultConfig.isConfigured;

    if (!incoming.isConfigured) {
      // Vault wiped on another device — mirror the wipe locally without re-pushing.
      this.vaultConfigGeneration += 1;
      this.clearAutoLockTimer();
      this.sealedVaultEnvelopes.clear();
      this.vaultSession.wipe();
      this.bookmarks = this.bookmarks.filter((b) => !b.isVault);
      this.persistBookmarks();
      this.vaultConfig = {
        ...DEFAULT_VAULT_CONFIG,
        ...incoming,
        isConfigured: false,
        failedAttempts: 0,
      };
      this.persist('vaultConfig', this.vaultConfig);
      return;
    }

    const keyChanged =
      wasConfigured &&
      Boolean(previousKey) &&
      previousKey !== incoming.encryptedVaultKeyWithPin;
    if (keyChanged) {
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      if (this.vaultSession.isUnlocked()) {
        // PIN or vault key rotated on another device — lock so this session unlocks with the new key.
        this.clearAutoLockTimer();
        this.vaultSession.lock();
      }
    }

    this.vaultConfig = {
      ...DEFAULT_VAULT_CONFIG,
      ...incoming,
      failedAttempts: keyChanged ? 0 : this.vaultConfig.failedAttempts || 0,
    };
    this.persist('vaultConfig', this.vaultConfig);
  }

  public setupVault(
    secret: string,
    wipeAfterAttempts = 5,
    autoLockMinutes = 5,
    options?: { unlockMode?: VaultUnlockMode },
  ): { success: boolean; error?: string } {
    try {
      const config = this.vaultSession.setup(secret, undefined, this.masterKey, options);
      config.wipeAfterAttempts = wipeAfterAttempts;
      config.autoLockTimeoutMinutes = autoLockMinutes;
      config.failedAttempts = 0;
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = config;
      this.queueVaultConfigSync();
      this.armAutoLockTimer();
      this.notify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  /**
   * Updates Vault lock/wipe policies without rotating keys or requiring secret re-entry.
   */
  public updateVaultPolicies(policies: {
    wipeAfterAttempts?: number;
    autoLockMinutes?: number;
  }): { success: boolean; error?: string } {
    if (!this.vaultConfig.isConfigured) {
      return { success: false, error: 'Private Vault is not configured.' };
    }
    const nextWipe =
      policies.wipeAfterAttempts !== undefined
        ? Math.min(10, Math.max(0, Math.floor(policies.wipeAfterAttempts)))
        : this.vaultConfig.wipeAfterAttempts;
    const nextAutoLock =
      policies.autoLockMinutes !== undefined
        ? Math.min(60, Math.max(1, Math.floor(policies.autoLockMinutes)))
        : this.vaultConfig.autoLockTimeoutMinutes;
    this.vaultConfig = {
      ...this.vaultConfig,
      wipeAfterAttempts: nextWipe,
      autoLockTimeoutMinutes: nextAutoLock,
    };
    this.queueVaultConfigSync();
    if (this.vaultSession.isUnlocked()) {
      this.armAutoLockTimer();
    }
    this.notify();
    return { success: true };
  }

  /**
   * Verifies the current unlock secret and re-wraps the existing Vault Master Key
   * under a new Strong Password or 7-Digit PIN using Argon2id v2.
   * Preserves all sealed Vault bookmarks and passkey unlock without key rotation.
   */
  public changeVaultUnlockSecret(
    currentSecret: string,
    newSecret: string,
    options?: {
      unlockMode?: VaultUnlockMode;
      wipeAfterAttempts?: number;
      autoLockMinutes?: number;
    },
  ): { success: boolean; error?: string } {
    if (!this.vaultConfig.isConfigured) {
      return { success: false, error: 'Private Vault is not configured.' };
    }
    try {
      const baseConfig: VaultConfig = {
        ...this.vaultConfig,
        wipeAfterAttempts:
          options?.wipeAfterAttempts !== undefined
            ? options.wipeAfterAttempts
            : this.vaultConfig.wipeAfterAttempts,
        autoLockTimeoutMinutes:
          options?.autoLockMinutes !== undefined
            ? options.autoLockMinutes
            : this.vaultConfig.autoLockTimeoutMinutes,
      };
      const updated = this.vaultSession.changeUnlockSecret(
        currentSecret,
        newSecret,
        baseConfig,
        { unlockMode: options?.unlockMode },
      );
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = { ...updated, failedAttempts: 0 };
      this.queueVaultConfigSync();
      this.unsealVaultBookmarksInMemory();
      this.armAutoLockTimer();
      this.notify();
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to update Vault unlock method.',
      };
    }
  }

  public restoreVaultFromSync(
    passphrase: string,
    localSecret: string,
    wipeAfterAttempts = 5,
    autoLockMinutes = 5,
    options?: { unlockMode?: VaultUnlockMode; kdfVersion?: 1 | 2 },
  ): { success: boolean; error?: string } {
    try {
      const inferredKdfVersion: 1 | 2 =
        options?.kdfVersion ??
        (this.vaultConfig.isConfigured && !isVaultArgon2Config(this.vaultConfig) ? 1 : 2);
      const config = this.vaultSession.restoreFromSync(
        passphrase,
        this.masterKey,
        localSecret,
        { unlockMode: options?.unlockMode, kdfVersion: inferredKdfVersion },
      );
      config.wipeAfterAttempts = wipeAfterAttempts;
      config.autoLockTimeoutMinutes = autoLockMinutes;
      config.failedAttempts = 0;
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = config;
      this.queueVaultConfigSync();

      this.unsealVaultBookmarksInMemory();
      this.armAutoLockTimer();
      this.notify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  public unlockVault(secret: string, externalConfig?: VaultConfig): VaultUnlockResult {
    const activeConfig = externalConfig || this.vaultConfig;
    if (!activeConfig.isConfigured) {
      return {
        success: false,
        error: 'Private Vault is not configured.',
        remainingAttempts: 0,
        wiped: false,
      };
    }

    const mode = getVaultUnlockMode(activeConfig);
    const success = this.vaultSession.unlock(secret, activeConfig);
    if (success) {
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = { ...activeConfig, failedAttempts: 0 };
      this.persist('vaultConfig', this.vaultConfig);
      this.unsealVaultBookmarksInMemory();
      this.armAutoLockTimer();
      this.notify();
      return { success: true };
    }

    // Failed attempt calculation and auto-wipe (0 disables auto-wipe)
    const newFailed = (activeConfig.failedAttempts || 0) + 1;
    const wipeThreshold = activeConfig.wipeAfterAttempts ?? 5;

    if (wipeThreshold > 0 && newFailed >= wipeThreshold) {
      // Auto-wipe on wrong secret only clears local vault state on THIS device so a typo
      // or stolen laptop cannot destroy the encrypted cloud vault on other devices.
      this.wipeVault({ scope: 'local' });
      return {
        success: false,
        error: 'Vault cleared on this device after too many failed attempts. Your cloud vault on other devices is untouched.',
        remainingAttempts: 0,
        wiped: true,
      };
    }

    this.vaultConfig = { ...activeConfig, failedAttempts: newFailed };
    this.persist('vaultConfig', this.vaultConfig);
    this.notify();
    return {
      success: false,
      error: mode === 'password' ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.',
      ...(wipeThreshold > 0 ? { remainingAttempts: wipeThreshold - newFailed } : {}),
      wiped: false,
    };
  }

  public async unlockVaultAsync(secret: string, externalConfig?: VaultConfig): Promise<VaultUnlockResult> {
    if (this.isUnlockingVault) {
      return {
        success: false,
        error: 'Unlock already in progress.',
        wiped: false,
      };
    }

    const activeConfig = externalConfig || this.vaultConfig;
    if (!activeConfig.isConfigured) {
      return {
        success: false,
        error: 'Private Vault is not configured.',
        remainingAttempts: 0,
        wiped: false,
      };
    }

    const mode = getVaultUnlockMode(activeConfig);
    this.isUnlockingVault = true;
    const startGeneration = this.vaultConfigGeneration;
    try {
      const success = await this.vaultSession.unlockAsync(secret, activeConfig);
      if (this.vaultConfigGeneration !== startGeneration) {
        if (success) {
          this.vaultSession.lock();
        }
        return {
          success: false,
          error: 'Vault configuration changed while unlocking. Please try again.',
          wiped: false,
        };
      }

      if (success) {
        this.vaultConfigGeneration += 1;
        this.sealedVaultEnvelopes.clear();
        this.vaultConfig = { ...activeConfig, failedAttempts: 0 };
        this.persist('vaultConfig', this.vaultConfig);
        this.unsealVaultBookmarksInMemory();
        this.armAutoLockTimer();
        this.notify();
        return { success: true };
      }

      // Failed attempt calculation and auto-wipe (0 disables auto-wipe)
      const latestConfig = externalConfig || this.vaultConfig;
      const newFailed = (latestConfig.failedAttempts || 0) + 1;
      const wipeThreshold = latestConfig.wipeAfterAttempts ?? 5;

      if (wipeThreshold > 0 && newFailed >= wipeThreshold) {
        this.wipeVault({ scope: 'local' });
        return {
          success: false,
          error: 'Vault cleared on this device after too many failed attempts. Your cloud vault on other devices is untouched.',
          remainingAttempts: 0,
          wiped: true,
        };
      }

      this.vaultConfig = { ...latestConfig, failedAttempts: newFailed };
      this.persist('vaultConfig', this.vaultConfig);
      this.notify();
      return {
        success: false,
        error: mode === 'password' ? 'Incorrect Vault password.' : 'Incorrect 7-digit PIN.',
        ...(wipeThreshold > 0 ? { remainingAttempts: wipeThreshold - newFailed } : {}),
        wiped: false,
      };
    } finally {
      this.isUnlockingVault = false;
    }
  }

  /**
   * Restores an unlocked Private Vault session in memory from a 32-byte Vault Master Key.
   */
  public restoreVaultSessionKey(key: Uint8Array): boolean {
    if (!this.vaultConfig.isConfigured || key.byteLength !== 32) {
      return false;
    }

    this.vaultSession.restoreSessionKey(key);
    this.unsealVaultBookmarksInMemory();
    this.notify();
    return true;
  }

  /**
   * Exports a passphrase-encrypted Vault Recovery Kit while the Vault is unlocked.
   * The kit contains only ciphertext and KDF metadata, never plaintext secrets.
   */
  public exportRecoveryKit(passphrase: string): {
    success: boolean;
    kit?: string;
    error?: string;
  } {
    if (!this.vaultConfig.isConfigured) {
      return { success: false, error: 'Private Vault is not configured.' };
    }
    if (!this.vaultSession.isUnlocked()) {
      return {
        success: false,
        error: 'Unlock Private Vault before creating a recovery kit.',
      };
    }
    const vaultKey = this.vaultSession.getVaultMasterKey();
    if (!vaultKey) {
      return { success: false, error: 'Vault key is not available.' };
    }
    const result = createVaultRecoveryKit(vaultKey, passphrase);
    if (!result.success) {
      return { success: false, error: result.error };
    }
    return { success: true, kit: serializeVaultRecoveryKit(result.kit) };
  }

  /**
   * Restores Vault access from a Recovery Kit and re-wraps the recovered key
   * under a new 7-digit PIN. Preserves sealed vault bookmarks and sync settings.
   */
  public restoreVaultFromRecoveryKit(
    kit: string,
    passphrase: string,
    newSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ): { success: boolean; error?: string } {
    if (!this.vaultConfig.isConfigured) {
      return {
        success: false,
        error: 'Private Vault is not configured on this device.',
      };
    }
    const decrypted = decryptVaultRecoveryKit(kit, passphrase);
    if (!decrypted.success) {
      return { success: false, error: decrypted.error };
    }
    try {
      const baseConfig: VaultConfig = {
        ...this.vaultConfig,
        wipeAfterAttempts:
          wipeAfterAttempts !== undefined
            ? wipeAfterAttempts
            : this.vaultConfig.wipeAfterAttempts,
        autoLockTimeoutMinutes:
          autoLockMinutes !== undefined
            ? autoLockMinutes
            : this.vaultConfig.autoLockTimeoutMinutes,
      };
      const config = this.vaultSession.rewrapWithSecret(
        decrypted.vaultMasterKey,
        newSecret,
        baseConfig,
        options,
      );
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = { ...config, failedAttempts: 0 };
      this.queueVaultConfigSync();
      this.unsealVaultBookmarksInMemory();
      this.armAutoLockTimer();
      this.notify();
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to restore vault from recovery kit.',
      };
    } finally {
      decrypted.vaultMasterKey.fill(0);
    }
  }

  /**
   * Stores a pre-wrapped passkey envelope created from a WebAuthn PRF output.
   */
  public enablePasskeyUnlock(
    passkeyConfig: PasskeyUnlockConfig,
  ): { success: boolean; error?: string } {
    if (!this.vaultConfig.isConfigured) {
      return { success: false, error: 'Private Vault is not configured.' };
    }
    if (!this.vaultSession.isUnlocked()) {
      return {
        success: false,
        error: 'Unlock Private Vault before enabling passkey unlock.',
      };
    }
    try {
      const validated = PasskeyUnlockConfigSchema.parse(passkeyConfig);
      this.vaultConfig = { ...this.vaultConfig, passkeyUnlock: validated };
      this.queueVaultConfigSync();
      this.notify();
      return { success: true };
    } catch {
      return { success: false, error: 'Invalid passkey configuration.' };
    }
  }

  public disablePasskeyUnlock(): void {
    const { passkeyUnlock: _removed, ...rest } = this.vaultConfig;
    this.vaultConfig = rest;
    this.queueVaultConfigSync();
    this.notify();
  }

  /**
   * Unlocks the Vault using a WebAuthn PRF output from the enrolled passkey.
   * Failed passkey attempts do not increment the PIN wipe counter.
   */
  public unlockVaultWithPasskey(
    prfOutput: Uint8Array,
    externalConfig?: VaultConfig,
  ): VaultUnlockResult {
    const activeConfig = externalConfig ?? this.vaultConfig;
    if (!activeConfig.isConfigured) {
      return {
        success: false,
        error: 'Private Vault is not configured.',
        remainingAttempts: 0,
        wiped: false,
      };
    }
    const envelope = activeConfig.passkeyUnlock;
    if (!envelope) {
      return {
        success: false,
        error: 'Passkey unlock is not configured.',
        remainingAttempts: 0,
        wiped: false,
      };
    }

    const unwrapped = unwrapPasskeyVaultKey(envelope, prfOutput);
    if (!unwrapped.success) {
      const wipeThreshold = activeConfig.wipeAfterAttempts ?? 5;
      const remaining =
        wipeThreshold > 0
          ? Math.max(0, wipeThreshold - (activeConfig.failedAttempts || 0))
          : undefined;
      return {
        success: false,
        error: 'Passkey verification failed.',
        ...(remaining !== undefined ? { remainingAttempts: remaining } : {}),
        wiped: false,
      };
    }

    try {
      this.vaultSession.restoreSessionKey(unwrapped.vaultMasterKey);
    } finally {
      unwrapped.vaultMasterKey.fill(0);
    }
    this.vaultConfigGeneration += 1;
    this.sealedVaultEnvelopes.clear();
    this.vaultConfig = { ...activeConfig, failedAttempts: 0 };
    this.persist('vaultConfig', this.vaultConfig);
    this.unsealVaultBookmarksInMemory();
    this.armAutoLockTimer();
    this.notify();
    return { success: true };
  }

  public lockVault(): void {
    this.vaultConfigGeneration += 1;
    this.clearAutoLockTimer();

    // 1. If currently unlocked, seal all in-memory vault items and attach ciphertext/nonce
    if (this.vaultSession.isUnlocked()) {
      this.bookmarks = this.bookmarks.map((b) => {
        if (b.isVault && b.title !== 'Locked Vault Item') {
          try {
            const sealed = this.vaultSession.seal(b);
            return {
              id: b.id,
              url: '',
              title: 'Locked Vault Item',
              description: '',
              notes: '',
              faviconUrl: '',
              previewImageUrl: '',
              tags: [],
              collectionId: b.collectionId || null,
              isVault: true,
              isArchived: Boolean(b.isArchived),
              isFavorite: Boolean(b.isFavorite),
              isPinned: Boolean(b.isPinned),
              createdAt: b.createdAt,
              updatedAt: b.updatedAt,
              deletedAt: b.deletedAt || null,
              versionClock: b.versionClock || {},
              ciphertext: sealed.ciphertext,
              nonce: sealed.nonce,
            };
          } catch {}
        }
        return b;
      });
    }

    // 2. Persist sealed state to storage
    this.persistBookmarks();

    // 3. Clear cached envelopes and zero out key from memory
    this.sealedVaultEnvelopes.clear();
    this.vaultSession.lock();

    // 4. Notify UI
    this.notify();
  }

  public wipeVault(options: { scope?: 'local' | 'global' } = {}): void {
    this.vaultConfigGeneration += 1;
    const scope = options.scope ?? 'global';
    const activeVaultKey = this.vaultSession.isUnlocked()
      ? this.vaultSession.getVaultMasterKey()
      : null;

    const vaultBookmarks = this.bookmarks.filter((b) => b.isVault);
    if (scope === 'global') {
      // Remove all vault bookmarks from memory & mutation log (and queue tombstones if unlocked)
      for (const b of vaultBookmarks) {
        if (activeVaultKey) {
          const { delta } = this.mutationLog.recordBookmarkMutation({
            bookmark: b,
            key: activeVaultKey,
            deviceId: this.deviceId,
            isDeleted: true,
          });
          this.pendingDeltas.push(delta);
        } else {
          this.mutationLog.recordTombstone(b.id);
        }
      }
    }

    this.clearAutoLockTimer();
    this.sealedVaultEnvelopes.clear();
    this.vaultSession.wipe();
    this.bookmarks = this.bookmarks.filter((b) => !b.isVault);
    this.deferredVaultDeltas = [];
    this.persistBookmarks();
    this.persistTombstones();
    this.persist('deferredVaultDeltas', this.deferredVaultDeltas);

    // Reset local vault config; only broadcast wipe delta when scope === 'global'.
    this.vaultConfig = {
      ...DEFAULT_VAULT_CONFIG,
      isConfigured: false,
    };
    if (scope === 'global') {
      this.queueVaultConfigSync();
    } else {
      this.persist('vaultConfig', this.vaultConfig);
      // Reset sync tracking (cursor, recentPushedIds, initial-pull flag) so the SAME
      // device also re-pulls its untouched cloud vault config instead of filtering it out.
      this.clearSyncTrackingState();
    }
    this.notify();
  }

  public enableVaultSync(passphrase: string, userPin: string): { success: boolean; error?: string } {
    try {
      const config = this.vaultSession.enableSync(passphrase, this.masterKey, userPin, this.vaultConfig);
      const newVaultKey = this.vaultSession.getVaultMasterKey()!;
      this.vaultConfigGeneration += 1;
      this.sealedVaultEnvelopes.clear();
      this.vaultConfig = config;

      // Re-seal every existing unlocked vault bookmark under the new synced vault key
      // and emit full sync deltas so all devices stay readable after key rotation.
      const rekeyedIds: string[] = [];
      this.bookmarks = this.bookmarks.map((b) => {
        if (!b.isVault || b.title === 'Locked Vault Item') return b;
        const { delta, updatedBookmark } = this.mutationLog.recordBookmarkMutation({
          bookmark: b,
          previousBookmark: b,
          key: newVaultKey,
          deviceId: this.deviceId,
          isDeleted: Boolean(b.deletedAt),
        });
        this.pendingDeltas = [...this.pendingDeltas, delta];
        rekeyedIds.push(updatedBookmark.id);
        return {
          ...updatedBookmark,
          ciphertext: delta.ciphertext,
          nonce: delta.nonce,
        } as Bookmark;
      });

      if (rekeyedIds.length > 0) {
        this.persistBookmarks(rekeyedIds);
        this.persist('pendingDeltas', this.pendingDeltas);
      }
      this.queueVaultConfigSync();
      this.notify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  public disableVaultSync(): void {
    this.vaultConfig = { ...this.vaultConfig, isSyncEnabled: false };
    this.queueVaultConfigSync();
    this.notify();
  }

  private persist(key: string, data: unknown): void {
    const serialized = JSON.stringify(data);
    if (this.lastPersistedJson.get(key) === serialized) {
      return;
    }
    this.storage.setItem(`${this.prefix}${key}`, serialized);
    this.lastPersistedJson.set(key, serialized);
  }

  private notify(): void {
    for (const callback of this.subscribers) {
      try {
        callback();
      } catch {}
    }
  }

  public subscribe(callback: () => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  // --- Getters ---

  public getDeviceId(): string {
    return this.deviceId;
  }

  public getBookmarks(): Bookmark[] {
    return this.bookmarks.filter((b) => !b.deletedAt);
  }

  public getTrashedBookmarks(): Bookmark[] {
    return this.bookmarks.filter((b) => Boolean(b.deletedAt));
  }

  public getBookmark(id: string): Bookmark | null {
    return this.bookmarks.find((b) => b.id === id) || null;
  }

  public getTags(): Tag[] {
    return [...this.tags];
  }

  public getCollections(): Collection[] {
    return [...this.collections];
  }

  public getFeedSources(): FeedSource[] {
    return [...this.feedSources];
  }

  public getFeedItemStore(): IFeedItemStore {
    return this.feedItemStore;
  }

  public async clearLocalFeedCache(): Promise<void> {
    await this.feedItemStore.clear().catch(() => {});
  }

  public addFeedSource(input: CreateFeedSourceInput): FeedSource {
    const normalizedUrl = input.url.trim();
    const id = deriveFeedSourceId(normalizedUrl);
    const existing = this.feedSources.find((f) => f.id === id);
    if (existing) return existing;

    const now = new Date().toISOString();
    let defaultTitle = 'RSS Feed';
    try {
      defaultTitle = new URL(normalizedUrl).hostname.replace(/^www\./, '');
    } catch {
      defaultTitle = normalizedUrl.slice(0, 128);
    }

    const validFolderId =
      input.folderId && this.collections.some((c) => c.id === input.folderId)
        ? input.folderId
        : null;

    const feed: FeedSource = {
      id,
      url: normalizedUrl,
      title: (input.title?.trim() || defaultTitle).slice(0, 128),
      siteUrl: input.siteUrl?.trim() || '',
      folderId: validFolderId,
      enabled: input.enabled ?? true,
      retentionDays: input.retentionDays ?? 30,
      maxItems: input.maxItems ?? 100,
      readEntryKeys: [],
      createdAt: now,
      updatedAt: now,
    };

    this.feedSources.push(feed);
    const delta = this.mutationLog.recordFeedSourceMutation({
      feedSource: feed,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    this.pendingDeltas.push(delta);
    this.persist('feedSources', this.feedSources);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    this.triggerGistAutoBackup();
    return feed;
  }

  public updateFeedSource(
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
  ): FeedSource | null {
    const idx = this.feedSources.findIndex((f) => f.id === id);
    if (idx < 0) return null;
    const existing = this.feedSources[idx]!;
    const nextFolderId =
      updates.folderId !== undefined
        ? updates.folderId && this.collections.some((c) => c.id === updates.folderId)
          ? updates.folderId
          : null
        : existing.folderId;

    const updated: FeedSource = {
      ...existing,
      ...(updates.url !== undefined ? { url: updates.url.trim() } : {}),
      ...(updates.title !== undefined && updates.title.trim()
        ? { title: updates.title.trim().slice(0, 128) }
        : {}),
      ...(updates.siteUrl !== undefined ? { siteUrl: updates.siteUrl.trim() } : {}),
      folderId: nextFolderId,
      ...(updates.enabled !== undefined ? { enabled: updates.enabled } : {}),
      ...(updates.retentionDays !== undefined ? { retentionDays: updates.retentionDays } : {}),
      ...(updates.maxItems !== undefined ? { maxItems: updates.maxItems } : {}),
      readEntryKeys: capReadEntryKeys(updates.readEntryKeys ?? existing.readEntryKeys ?? []),
      updatedAt: new Date().toISOString(),
    };

    this.feedSources[idx] = updated;
    const delta = this.mutationLog.recordFeedSourceMutation({
      feedSource: updated,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    this.pendingDeltas.push(delta);
    this.persist('feedSources', this.feedSources);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    this.triggerGistAutoBackup();
    return updated;
  }

  public setFeedEntryRead(feedId: string, entryKey: string, isRead: boolean): FeedSource | null {
    const existing = this.feedSources.find((f) => f.id === feedId);
    if (!existing) return null;
    const current = existing.readEntryKeys ?? [];
    const hasKey = current.includes(entryKey);
    if (isRead === hasKey) return existing;
    const nextKeys = isRead
      ? capReadEntryKeys([...current, entryKey])
      : current.filter((k) => k !== entryKey);
    return this.updateFeedSource(feedId, { readEntryKeys: nextKeys });
  }

  public deleteFeedSource(id: string): boolean {
    const idx = this.feedSources.findIndex((f) => f.id === id);
    if (idx < 0) return false;
    const existing = this.feedSources[idx]!;
    this.feedSources.splice(idx, 1);

    const delta = this.mutationLog.recordFeedSourceMutation({
      feedSource: existing,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
      isDeleted: true,
    });
    this.pendingDeltas.push(delta);
    this.persist('feedSources', this.feedSources);
    this.persist('pendingDeltas', this.pendingDeltas);
    void this.feedItemStore.deleteFeed(id).catch(() => {});
    this.notify();
    this.triggerGistAutoBackup();
    return true;
  }

  public getPendingDeltasCount(): number {
    return this.pendingDeltas.length;
  }

  public getDeferredDeltasCount(): number {
    return this.deferredVaultDeltas.length;
  }

  public getDeadLetterDeltasCount(): number {
    return this.deadLetterCount;
  }

  public clearDeadLetterDeltas(): void {
    this.deadLetterCount = 0;
    this.storage.removeItem(`${this.prefix}deadLetterDeltas`);
    this.notify();
  }

  private async runInitialSync(forceFullPush: boolean): Promise<string | undefined> {
    try {
      const syncRes = await this.sync(forceFullPush);
      if (!syncRes.success && !syncRes.skipped) {
        return syncRes.error?.trim() || 'Initial sync failed. Changes will retry.';
      }
      return undefined;
    } catch (err) {
      return err instanceof Error ? err.message : 'Initial sync failed. Changes will retry.';
    }
  }

  private installLoginMasterKey(newMasterKeyB64: string): boolean {
    const keyChanged = newMasterKeyB64 !== this.masterKeyBase64;
    const hadOldKeyPending = keyChanged && this.pendingDeltas.length > 0;
    this.setMasterKey(newMasterKeyB64);
    if (hadOldKeyPending) {
      // Unsent deltas were sealed under the prior (guest/other) Master Key and would
      // upload undecryptable ciphertext. Drop them and re-encrypt non-demo local data.
      this.pendingDeltas = [];
      this.persist('pendingDeltas', this.pendingDeltas);
      this.clearDemoData();
      return this.bookmarks.length > 0 || this.collections.length > 0 || this.tags.length > 0;
    }
    return false;
  }

  private persistTombstones(): void {
    this.persist('deletedTombstones', this.mutationLog.getTombstones());
    this.persist('deletedTombstoneClocks', this.mutationLog.getTombstoneClocks());
    this.persist('deletedPurgedClocks', this.mutationLog.getPurgedClocks());
  }

  public getSyncCursor(): number {
    return this.syncCursor;
  }

  public getLastServerLatestSeq(): number | null {
    return this.lastServerLatestSeq;
  }

  public getLastSyncedAt(): string | null {
    return this.lastSyncedAt;
  }

  public resetSyncCursorForFullPull(): void {
    this.syncCursor = 0;
    this.recentPushedIds = [];
    this.recentPushedSet.clear();
    this.persist('syncCursor', 0);
    this.persist('recentPushedIds', []);
    this.notify();
  }

  public async fullRepull(): Promise<{
    success: boolean;
    pulledCount: number;
    pushedCount: number;
    skipped?: boolean;
    reason?: 'already_syncing' | 'lock_busy';
    statusCode?: number;
    retryAfterMs?: number;
    upgradeRequired?: boolean;
    error?: string;
  }> {
    this.resetSyncCursorForFullPull();
    return this.sync(false, { bypassCache: true });
  }

  public getLastCompactedSeq(): number {
    return this.lastCompactedSeq;
  }

  public getHasCompletedInitialPull(): boolean {
    return this.hasCompletedInitialPull;
  }

  public getIsSyncing(): boolean {
    return this.isSyncing;
  }

  public getSyncServerUrl(): string {
    return this.relayTransport.getServerUrl();
  }

  public setSyncServerUrl(url: string): void {
    this.relayTransport.setServerUrl(url);
  }

  // --- Authentication Seam ---

  public getAuthToken(): string | null {
    return this.authToken;
  }

  public getAuthUser(): User | null {
    return this.authUser ? { ...this.authUser } : null;
  }

  public setAuthToken(token: string | null): void {
    this.authToken = token;
    this.relayTransport.setAuthToken(token);
    if (token) {
      this.storage.setItem(`${this.prefix}authToken`, token);
    } else {
      this.storage.removeItem(`${this.prefix}authToken`);
    }
  }

  public setAuthUser(user: User | null): void {
    this.authUser = user;
    if (user) {
      this.persist('authUser', user);
    } else {
      this.storage.removeItem(`${this.prefix}authUser`);
    }
  }

  public async sendRegistrationOtp(
    email: string,
  ): Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) {
      return { success: false, error: 'Sync server URL is not configured' };
    }

    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/register/send-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { success: false, error: data.error || `Failed to send verification code (${res.status})` };
      }

      return {
        success: true,
        message: data.message || 'Verification code sent.',
        devOtp: data.devOtp,
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Network error sending OTP' };
    }
  }

  private async fetchLoginParams(
    identifier: string,
  ): Promise<
    | { success: true; kdfSalt: string; kdfVersion: 1 | 2 }
    | { success: false; error: string }
  > {
    const serverUrl = this.getSyncServerUrl();
    const trimmed = identifier.trim().toLowerCase();
    if (!serverUrl) {
      return { success: true, kdfSalt: trimmed, kdfVersion: 1 };
    }
    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/login/params`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: trimmed }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          kdfSalt?: unknown;
          kdfVersion?: unknown;
        };
        if (
          typeof data.kdfSalt === 'string' &&
          data.kdfSalt.trim().length > 0 &&
          (data.kdfVersion === 1 || data.kdfVersion === 2)
        ) {
          return {
            success: true,
            kdfSalt: data.kdfSalt.trim(),
            kdfVersion: data.kdfVersion,
          };
        }
        return {
          success: false,
          error: 'Server returned invalid login parameters.',
        };
      }
      // Fall back to v1 email salt only for legacy servers lacking /login/params.
      if (res.status === 404) {
        return { success: true, kdfSalt: trimmed, kdfVersion: 1 };
      }
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        success: false,
        error: errData.error || `Failed to load login parameters (${res.status}).`,
      };
    } catch (err) {
      return {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : 'Network error loading login parameters.',
      };
    }
  }

  public async registerAccount(
    email: string,
    password: string,
    otpCode: string,
    deviceName?: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; user?: User; initialSyncError?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) {
      return { success: false, error: 'Sync server URL is not configured' };
    }

    try {
      const kdfSalt = generateOpaqueKdfSalt();
      const { authKeyHash, encKey } = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(kdfSalt, 2),
        password,
        pbkdf2Rounds,
      );
      const envelope = wrapMasterKey(this.masterKey, encKey);

      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          authKeyHash,
          wrappedMasterKey: envelope.wrappedMasterKey,
          wrappedMasterKeyNonce: envelope.wrappedMasterKeyNonce,
          deviceId: this.deviceId,
          deviceName,
          otpCode,
          kdfSalt,
          kdfVersion: 2,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || `Registration failed with status ${res.status}` };
      }

      const data = await res.json();
      this.setAuthToken(data.accessToken);
      this.setAuthUser(data.user);
      if (data.refreshToken) {
        this.storage.setItem(`${this.prefix}refreshToken`, data.refreshToken);
      }

      // Initial sync
      const initialSyncError = await this.runInitialSync(true);
      this.notify();

      return {
        success: true,
        user: data.user,
        ...(initialSyncError ? { initialSyncError } : {}),
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Registration request failed' };
    }
  }

  public async loginAccount(
    identifier: string,
    password: string,
    deviceName?: string,
    pbkdf2Rounds?: number,
  ): Promise<{
    success: boolean;
    requires2FA?: boolean;
    challengeToken?: string;
    kdfSalt?: string;
    kdfVersion?: 1 | 2;
    user?: User;
    initialSyncError?: string;
    error?: string;
  }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) {
      return { success: false, error: 'Sync server URL is not configured' };
    }

    try {
      const normalized = identifier.trim().toLowerCase();
      const params = await this.fetchLoginParams(normalized);
      if (!params.success) {
        return { success: false, error: params.error };
      }
      const { authKeyHash, encKey } = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(params.kdfSalt, params.kdfVersion),
        password,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;

      const res = await fetchFn(`${serverUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(normalized.includes('@') ? { email: normalized } : {}),
          identifier: normalized,
          authKeyHash,
          deviceId: this.deviceId,
          deviceName,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || `Login failed with status ${res.status}` };
      }

      const data = await res.json();

      if (data.requires2FA) {
        return {
          success: true,
          requires2FA: true,
          challengeToken: data.challengeToken,
          kdfSalt: params.kdfSalt,
          kdfVersion: params.kdfVersion,
        };
      }

      // Unwrap and install remote Master Key (fail closed if missing)
      if (!data.wrappedMasterKey || !data.wrappedMasterKeyNonce) {
        encKey.fill(0);
        return {
          success: false,
          error: 'Login response is missing encrypted master key.',
        };
      }
      let shouldForceReencrypt = false;
      try {
        const unwrapRes = unwrapMasterKey(data.wrappedMasterKey, data.wrappedMasterKeyNonce, encKey);
        if (unwrapRes.masterKey) {
          shouldForceReencrypt = this.installLoginMasterKey(
            uint8ArrayToBase64(unwrapRes.masterKey),
          );
          unwrapRes.masterKey.fill(0);
        } else {
          return { success: false, error: `Failed to decrypt master key: ${unwrapRes.error}` };
        }
      } finally {
        encKey.fill(0);
      }

      this.setAuthToken(data.accessToken);
      this.setAuthUser(data.user);
      if (data.refreshToken) {
        this.storage.setItem(`${this.prefix}refreshToken`, data.refreshToken);
      }

      // Initial sync
      const initialSyncError = await this.runInitialSync(shouldForceReencrypt);
      this.notify();

      return {
        success: true,
        user: data.user,
        ...(initialSyncError ? { initialSyncError } : {}),
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Login request failed' };
    }
  }

  public async verify2FALogin(
    challengeToken: string,
    code: string,
    identifier: string,
    password: string,
    pbkdf2Rounds?: number,
    kdfOverride?: { kdfSalt: string; kdfVersion: 1 | 2 },
  ): Promise<{ success: boolean; user?: User; initialSyncError?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) {
      return { success: false, error: 'Sync server URL is not configured' };
    }

    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/2fa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken,
          code,
          deviceId: this.deviceId,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || '2FA verification failed' };
      }

      const data = await res.json();
      const params = kdfOverride
        ? { success: true as const, ...kdfOverride }
        : await this.fetchLoginParams(identifier);
      if (!params.success) {
        return { success: false, error: params.error };
      }
      const { encKey } = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(params.kdfSalt, params.kdfVersion),
        password,
        pbkdf2Rounds,
      );

      if (!data.wrappedMasterKey || !data.wrappedMasterKeyNonce) {
        encKey.fill(0);
        return {
          success: false,
          error: '2FA verification response is missing encrypted master key.',
        };
      }
      let shouldForceReencrypt = false;
      try {
        const unwrapRes = unwrapMasterKey(data.wrappedMasterKey, data.wrappedMasterKeyNonce, encKey);
        if (unwrapRes.masterKey) {
          shouldForceReencrypt = this.installLoginMasterKey(
            uint8ArrayToBase64(unwrapRes.masterKey),
          );
          unwrapRes.masterKey.fill(0);
        } else {
          return { success: false, error: `Failed to decrypt master key: ${unwrapRes.error}` };
        }
      } finally {
        encKey.fill(0);
      }

      this.setAuthToken(data.accessToken);
      this.setAuthUser(data.user);
      if (data.refreshToken) {
        this.storage.setItem(`${this.prefix}refreshToken`, data.refreshToken);
      }

      const initialSyncError = await this.runInitialSync(shouldForceReencrypt);
      this.notify();

      return {
        success: true,
        user: data.user,
        ...(initialSyncError ? { initialSyncError } : {}),
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || '2FA verification request failed' };
    }
  }

  public async listDevices(): Promise<{
    success: boolean;
    devices?: Array<{ id: string; name: string; last_seen_at: string; created_at: string }>;
    error?: string;
  }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) return { success: false, error: 'Not authenticated' };
    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/devices`, {
        headers: { Authorization: `Bearer ${this.authToken}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || 'Failed to load devices' };
      }
      const data = await res.json();
      return { success: true, devices: Array.isArray(data.devices) ? data.devices : [] };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Failed to load devices' };
    }
  }

  public async logoutAllDevices(): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    const refreshToken = this.storage.getItem(`${this.prefix}refreshToken`);
    if (serverUrl) {
      try {
        const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
        await fetchFn(`${serverUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(this.authToken ? { Authorization: `Bearer ${this.authToken}` } : {}),
          },
          body: JSON.stringify({ refreshToken, allDevices: true }),
        });
      } catch {}
    }
    this.setAuthToken(null);
    this.setAuthUser(null);
    this.storage.removeItem(`${this.prefix}refreshToken`);
    this.clearSyncTrackingState();
    this.notify();
    return { success: true };
  }

  private async deriveCurrentAndOptionalV2Upgrade(currentPassword: string, pbkdf2Rounds?: number) {
    const identifier = this.authUser?.username || this.authUser?.email || '';
    const params = await this.fetchLoginParams(identifier);
    if (!params.success) {
      throw new Error(params.error);
    }
    const currentKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
      buildAuthKdfSaltString(params.kdfSalt, params.kdfVersion),
      currentPassword,
      pbkdf2Rounds,
    );

    let kdfUpgrade:
      | {
          newKdfSalt: string;
          newKdfVersion: 2;
          newAuthKeyHash: string;
          newWrappedMasterKey: string;
          newWrappedMasterKeyNonce: string;
        }
      | undefined;

    if (params.kdfVersion !== 2) {
      const newKdfSalt = generateOpaqueKdfSalt();
      const newKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(newKdfSalt, 2),
        currentPassword,
        pbkdf2Rounds,
      );
      const wrap = wrapMasterKey(this.masterKey, newKeys.encKey);
      kdfUpgrade = {
        newKdfSalt,
        newKdfVersion: 2,
        newAuthKeyHash: newKeys.authKeyHash,
        newWrappedMasterKey: wrap.wrappedMasterKey,
        newWrappedMasterKeyNonce: wrap.wrappedMasterKeyNonce,
      };
    }

    return { params, currentKeys, kdfUpgrade };
  }

  public async setUsername(
    username: string | null,
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; user?: User; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const { currentKeys, kdfUpgrade } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/username`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          username: username ? username.trim().toLowerCase() : null,
          authKeyHash: currentKeys.authKeyHash,
          ...(username && kdfUpgrade ? { kdfUpgrade } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to update username' };
      if (data.user) {
        this.setAuthUser(data.user);
        this.notify();
      }
      return { success: true, user: data.user };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Username update failed' };
    }
  }

  public async sendEmailChangeOtp(
    newEmail: string,
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/email/change/send-otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          newEmail: newEmail.trim().toLowerCase(),
          authKeyHash: currentKeys.authKeyHash,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to send verification code' };
      return { success: true, message: data.message, devOtp: data.devOtp };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Failed to send verification code' };
    }
  }

  public async changeEmail(
    newEmail: string,
    otpCode: string,
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; user?: User; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const { currentKeys, kdfUpgrade } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/email/change`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          newEmail: newEmail.trim().toLowerCase(),
          otpCode: otpCode.trim(),
          authKeyHash: currentKeys.authKeyHash,
          ...(kdfUpgrade ? { kdfUpgrade } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to change email' };
      if (data.accessToken) this.setAuthToken(data.accessToken);
      if (data.refreshToken) this.storage.setItem(`${this.prefix}refreshToken`, data.refreshToken);
      if (data.user) this.setAuthUser(data.user);
      this.notify();
      return { success: true, user: data.user };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Failed to change email' };
    }
  }

  public async changePassword(
    currentPassword: string,
    newPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const identifier = this.authUser.username || this.authUser.email;
      const params = await this.fetchLoginParams(identifier);
      if (!params.success) {
        return { success: false, error: params.error };
      }
      const saltString = buildAuthKdfSaltString(params.kdfSalt, params.kdfVersion);
      const oldKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
        saltString,
        currentPassword,
        pbkdf2Rounds,
      );
      const newKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
        saltString,
        newPassword,
        pbkdf2Rounds,
      );
      try {
        const newWrap = wrapMasterKey(this.masterKey, newKeys.encKey);

        const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
        const res = await fetchFn(`${serverUrl}/api/auth/password/change`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.authToken}`,
          },
          body: JSON.stringify({
            oldAuthKeyHash: oldKeys.authKeyHash,
            newAuthKeyHash: newKeys.authKeyHash,
            newWrappedMasterKey: newWrap.wrappedMasterKey,
            newWrappedMasterKeyNonce: newWrap.wrappedMasterKeyNonce,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { success: false, error: data.error || 'Failed to change password' };
        // Server invalidates all sessions after password change; clear local tokens immediately.
        this.setAuthToken(null);
        this.setAuthUser(null);
        this.storage.removeItem(`${this.prefix}refreshToken`);
        this.clearSyncTrackingState();
        this.notify();
        return { success: true };
      } finally {
        oldKeys.encKey.fill(0);
        newKeys.encKey.fill(0);
      }
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Password change failed' };
    }
  }

  public async sendRecoveryEmailOtp(
    recoveryEmail: string,
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) return { success: false, error: 'Not authenticated' };
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/email/send-otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          authKeyHash: currentKeys.authKeyHash,
          recoveryEmail: recoveryEmail.trim().toLowerCase(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to send verification code' };
      return { success: true, message: data.message, devOtp: data.devOtp };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Request failed' };
    }
  }

  public async verifyRecoveryEmail(
    recoveryEmail: string,
    otpCode: string,
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; user?: User; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) return { success: false, error: 'Not authenticated' };
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/email/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          authKeyHash: currentKeys.authKeyHash,
          recoveryEmail: recoveryEmail.trim().toLowerCase(),
          otpCode: otpCode.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Verification failed' };
      if (data.user) {
        this.setAuthUser(data.user);
        this.notify();
      }
      return { success: true, user: data.user };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Request failed' };
    }
  }

  public async removeRecoveryEmail(
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; user?: User; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) return { success: false, error: 'Not authenticated' };
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/email`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({ authKeyHash: currentKeys.authKeyHash }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to remove backup email' };
      if (data.user) {
        this.setAuthUser(data.user);
        this.notify();
      }
      return { success: true, user: data.user };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Request failed' };
    }
  }

  public async generateAndSaveRecoveryKey(
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{
    success: boolean;
    recoveryKey?: string;
    emergencyKitText?: string;
    user?: User;
    error?: string;
  }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const recoveryKey = generateAccountRecoveryKey();
      const envelope = wrapMasterKeyWithRecoveryKey(this.masterKey, recoveryKey);
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/key`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          authKeyHash: currentKeys.authKeyHash,
          ...envelope,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to save Recovery Key' };
      if (data.user) {
        this.setAuthUser(data.user);
        this.notify();
      }
      const emergencyKitText = serializeAccountEmergencyKit({
        email: this.authUser.email,
        username: data.user?.username ?? this.authUser.username,
        recoveryKey,
      });
      return { success: true, recoveryKey, emergencyKitText, user: data.user };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Failed to generate Recovery Key' };
    }
  }

  public async startAccountRecovery(
    email: string,
  ): Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) return { success: false, error: 'Sync server URL is not configured' };
    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to send recovery code' };
      return { success: true, message: data.message, devOtp: data.devOtp };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Recovery request failed' };
    }
  }

  public async completeAccountRecovery(
    email: string,
    otpCode: string,
    recoveryKey: string,
    newPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) return { success: false, error: 'Sync server URL is not configured' };
    try {
      const { recoveryKeyHash } = deriveAccountRecoveryKeys(recoveryKey);
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const envRes = await fetchFn(`${serverUrl}/api/auth/recovery/envelope`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otpCode: otpCode.trim(),
          recoveryKeyHash,
        }),
      });
      const envData = await envRes.json().catch(() => ({}));
      if (!envRes.ok) return { success: false, error: envData.error || 'Verification failed' };

      const unwrapped = unwrapMasterKeyWithRecoveryKey(
        envData.recoveryWrappedMasterKey,
        envData.recoveryWrappedMasterKeyNonce,
        recoveryKey,
      );
      if (!unwrapped.masterKey) {
        return { success: false, error: unwrapped.error || 'Incorrect Recovery Key.' };
      }

      const newKdfSalt = generateOpaqueKdfSalt();
      const newKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(newKdfSalt, 2),
        newPassword,
        pbkdf2Rounds,
      );
      let newWrap: { wrappedMasterKey: string; wrappedMasterKeyNonce: string };
      try {
        newWrap = wrapMasterKey(unwrapped.masterKey, newKeys.encKey);
      } finally {
        unwrapped.masterKey.fill(0);
        newKeys.encKey.fill(0);
      }

      const completeRes = await fetchFn(`${serverUrl}/api/auth/recovery/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otpCode: otpCode.trim(),
          recoveryKeyHash,
          newKdfSalt,
          newKdfVersion: 2,
          newAuthKeyHash: newKeys.authKeyHash,
          newWrappedMasterKey: newWrap.wrappedMasterKey,
          newWrappedMasterKeyNonce: newWrap.wrappedMasterKeyNonce,
        }),
      });
      const completeData = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok) {
        return { success: false, error: completeData.error || 'Failed to complete recovery' };
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Account recovery failed' };
    }
  }

  public async resetAccountVault(
    email: string,
    otpCode: string,
    newPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl) return { success: false, error: 'Sync server URL is not configured' };
    try {
      const freshMasterKey = generateMasterKey();
      const newKdfSalt = generateOpaqueKdfSalt();
      const newKeys = await deriveAuthAndEncryptionKeysWithSaltAsync(
        buildAuthKdfSaltString(newKdfSalt, 2),
        newPassword,
        pbkdf2Rounds,
      );
      let newWrap: { wrappedMasterKey: string; wrappedMasterKeyNonce: string };
      try {
        newWrap = wrapMasterKey(freshMasterKey, newKeys.encKey);
      } finally {
        freshMasterKey.fill(0);
        newKeys.encKey.fill(0);
      }

      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/recovery/reset-vault`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          otpCode: otpCode.trim(),
          confirmReset: true,
          newKdfSalt,
          newKdfVersion: 2,
          newAuthKeyHash: newKeys.authKeyHash,
          newWrappedMasterKey: newWrap.wrappedMasterKey,
          newWrappedMasterKeyNonce: newWrap.wrappedMasterKeyNonce,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Vault reset failed' };
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Vault reset failed' };
    }
  }

  private clearAccountState(): void {
    this.vaultConfigGeneration += 1;
    this.clearAutoLockTimer();
    if (this.gistDebounceTimer) {
      clearTimeout(this.gistDebounceTimer);
      this.gistDebounceTimer = null;
    }

    // Remove per-record bookmark keys and legacy monolithic bookmarks before clearing in-memory IDs.
    for (const b of this.bookmarks) {
      this.storage.removeItem(`${this.prefix}bm_${b.id}`);
    }
    for (const id of this.persistedBookmarkIds) {
      this.storage.removeItem(`${this.prefix}bm_${id}`);
    }
    this.storage.removeItem(`${this.prefix}bm_index`);
    this.storage.removeItem(`${this.prefix}bookmarks`);

    this.accountEpoch++;
    this.persistedBookmarkIds.clear();
    this.sealedVaultEnvelopes.clear();
    this.lastPersistedJson.clear();
    this.vaultSession.wipe();

    this.bookmarks = [];
    this.collections = [];
    this.tags = [];
    this.feedSources = [];
    this.pendingDeltas = [];
    void this.feedItemStore.clear().catch(() => {});
    this.deferredVaultDeltas = [];
    this.deadLetterCount = 0;
    this.storage.removeItem(`${this.prefix}deadLetterDeltas`);
    this.mutationLog.setTombstones({});
    this.mutationLog.setTombstoneClocks({});
    this.mutationLog.setPurgedClocks({});

    this.vaultConfig = { ...DEFAULT_VAULT_CONFIG };
    this.userPreferences = {};
    this.storage.removeItem(`${this.prefix}userPreferences`);
    this.gistConfig = {
      token: '',
      gistId: null,
      autoSync: false,
      lastSyncAt: null,
      lastError: null,
    };

    // Zero old master key and install a fresh random key so a subsequent user never shares keys.
    this.masterKey.fill(0);
    this.masterKey = generateMasterKey();
    this.masterKeyBase64 = uint8ArrayToBase64(this.masterKey);
    this.storage.setItem(`${this.prefix}masterKey`, this.masterKeyBase64);

    this.persist('collections', this.collections);
    this.persist('tags', this.tags);
    this.persist('feedSources', this.feedSources);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.persist('vaultConfig', this.vaultConfig);
    this.persist('gistConfig', this.gistConfig);
    this.persistTombstones();
    this.clearSyncTrackingState();
  }

  public async deleteAccount(
    currentPassword: string,
    totpCode?: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken || !this.authUser) {
      return { success: false, error: 'Not authenticated' };
    }
    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/account`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          authKeyHash: currentKeys.authKeyHash,
          ...(totpCode?.trim() ? { totpCode: totpCode.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { success: false, error: data.error || 'Failed to delete account' };
      this.setAuthToken(null);
      this.setAuthUser(null);
      this.storage.removeItem(`${this.prefix}refreshToken`);
      this.clearAccountState();
      this.notify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Account deletion failed' };
    }
  }

  public async logoutAccount(): Promise<void> {
    const serverUrl = this.getSyncServerUrl();
    const refreshToken = this.storage.getItem(`${this.prefix}refreshToken`);

    if (serverUrl) {
      try {
        const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
        await fetchFn(`${serverUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(this.authToken ? { Authorization: `Bearer ${this.authToken}` } : {}),
          },
          body: JSON.stringify({ refreshToken }),
        });
      } catch {}
    }

    this.setAuthToken(null);
    this.setAuthUser(null);
    this.storage.removeItem(`${this.prefix}refreshToken`);
    this.clearAccountState();
    this.notify();
  }

  public async setup2FA(): Promise<{
    success: boolean;
    data?: { secret: string; otpauthUri: string; backupCodes: string[] };
    error?: string;
  }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) {
      return { success: false, error: 'Not authenticated or server URL missing' };
    }

    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/2fa/setup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || 'Failed to setup 2FA' };
      }

      const data = await res.json();
      return { success: true, data };
    } catch (err) {
      return { success: false, error: (err as Error).message || '2FA setup request failed' };
    }
  }

  public async enable2FA(
    secret: string,
    code: string,
    backupCodes: string[],
    currentPassword: string,
    pbkdf2Rounds?: number,
  ): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) {
      return { success: false, error: 'Not authenticated or server URL missing' };
    }

    try {
      const { currentKeys } = await this.deriveCurrentAndOptionalV2Upgrade(
        currentPassword,
        pbkdf2Rounds,
      );
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/2fa/enable`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({
          authKeyHash: currentKeys.authKeyHash,
          secret,
          code,
          backupCodes,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || 'Failed to enable 2FA' };
      }

      if (this.authUser) {
        this.setAuthUser({ ...this.authUser, totpEnabled: true });
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message || '2FA enable request failed' };
    }
  }

  public async disable2FA(code: string): Promise<{ success: boolean; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) {
      return { success: false, error: 'Not authenticated or server URL missing' };
    }

    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/2fa/disable`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.authToken}`,
        },
        body: JSON.stringify({ code }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        return { success: false, error: errData.error || 'Failed to disable 2FA' };
      }

      if (this.authUser) {
        this.setAuthUser({ ...this.authUser, totpEnabled: false });
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message || '2FA disable request failed' };
    }
  }

  public async checkAuthSession(options?: {
    onTokensRotated?: () => Promise<void> | void;
  }): Promise<{ success: boolean; user?: User; error?: string }> {
    const serverUrl = this.getSyncServerUrl();
    if (!serverUrl || !this.authToken) {
      return { success: false, error: 'No active session' };
    }

    try {
      const fetchFn = (this.relayTransport as any).fetchFn || globalThis.fetch;
      const res = await fetchFn(`${serverUrl}/api/auth/me`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.authToken}`,
        },
      });

      if (res.ok) {
        const data = await res.json();
        this.setAuthUser(data.user);
        return { success: true, user: data.user };
      }

      const refreshToken = this.storage.getItem(`${this.prefix}refreshToken`);
      if (res.status === 401 && refreshToken) {
        type RefreshOutcome =
          | { status: 'ok'; user: User }
          | { status: 'revoked' }
          | { status: 'transient'; error: string };

        const runRefresh = async (): Promise<RefreshOutcome> => {
          // If another same-origin context already rotated the token while we waited for the lock,
          // adopt the newly stored access token instead of replaying the old refresh token.
          const latestAccessToken = this.storage.getItem(`${this.prefix}authToken`);
          if (latestAccessToken && latestAccessToken !== this.authToken) {
            this.setAuthToken(latestAccessToken);
            this.notify();
            const profileRes = await fetchFn(`${serverUrl}/api/auth/me`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${latestAccessToken}` },
            });
            if (profileRes.ok) {
              const profileData = await profileRes.json();
              this.setAuthUser(profileData.user);
              return { status: 'ok', user: profileData.user };
            }
            if (profileRes.status !== 401) {
              return {
                status: 'transient',
                error: `Session verification temporarily unavailable (${profileRes.status}).`,
              };
            }
          }

          const latestRefreshToken = this.storage.getItem(`${this.prefix}refreshToken`) || refreshToken;
          const refreshRes = await fetchFn(`${serverUrl}/api/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: latestRefreshToken }),
          });

          if (refreshRes.ok) {
            const refreshData = await refreshRes.json();
            this.setAuthToken(refreshData.accessToken);
            if (refreshData.refreshToken) {
              this.storage.setItem(`${this.prefix}refreshToken`, refreshData.refreshToken);
            }
            if (options?.onTokensRotated) {
              await options.onTokensRotated();
            }
            this.notify();
            const profileRes = await fetchFn(`${serverUrl}/api/auth/me`, {
              method: 'GET',
              headers: { Authorization: `Bearer ${refreshData.accessToken}` },
            });
            if (profileRes.ok) {
              const profileData = await profileRes.json();
              this.setAuthUser(profileData.user);
              return { status: 'ok', user: profileData.user };
            }
            if (profileRes.status === 401 || profileRes.status === 403) {
              return { status: 'revoked' };
            }
            return {
              status: 'transient',
              error: `Session verification temporarily unavailable (${profileRes.status}).`,
            };
          }
          if (refreshRes.status === 401 || refreshRes.status === 403) {
            return { status: 'revoked' };
          }
          return {
            status: 'transient',
            error: `Token refresh temporarily unavailable (${refreshRes.status}).`,
          };
        };

        const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
        const refreshOutcome =
          locks && typeof locks.request === 'function'
            ? await locks.request('tessera-refresh-lock', runRefresh)
            : await runRefresh();
        if (refreshOutcome.status === 'ok') {
          return { success: true, user: refreshOutcome.user };
        }
        if (refreshOutcome.status === 'transient') {
          return { success: false, error: refreshOutcome.error };
        }
        await this.logoutAccount();
        return { success: false, error: 'Session expired' };
      }

      // Only log out on explicit auth rejection; keep local session alive on 429 / 5xx outages.
      if (res.status === 401 || res.status === 403) {
        await this.logoutAccount();
        return { success: false, error: 'Session expired' };
      }

      return {
        success: false,
        error: `Session verification temporarily unavailable (${res.status}).`,
      };
    } catch (err) {
      return { success: false, error: (err as Error).message || 'Session verification failed' };
    }
  }

  // --- Mutation Operations ---

  public addBookmark(input: CreateBookmarkInput & { id?: string; idempotencyKey?: string }): Bookmark {
    const explicitId =
      typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : null;
    const idempotencyKey =
      typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim().length > 0
        ? input.idempotencyKey.trim()
        : null;
    const id = explicitId ?? (idempotencyKey ? deriveBookmarkIdFromKey(idempotencyKey) : crypto.randomUUID());
    if (explicitId || idempotencyKey) {
      const existing = this.bookmarks.find((b) => b.id === id && !b.deletedAt);
      if (existing) {
        return existing;
      }
    }
    const isVaultItem = Boolean(input.isVault);

    let normalizedUrl = (input.url || '').trim();
    if (normalizedUrl && !/^https?:\/\//i.test(normalizedUrl)) {
      normalizedUrl = `https://${normalizedUrl}`;
    }
    const safeEmbeddedImage = isSafeEmbeddedImageDataUri(input.embeddedImage);
    const kind = input.kind;

    const defaultFavicon =
      isVaultItem || !normalizedUrl || kind === 'note' ? '' : getOriginFaviconUrl(normalizedUrl);
    const storedFavicon = normalizedUrl ? sanitizeFaviconUrl(input.faviconUrl, normalizedUrl) : '';

    const now = new Date().toISOString();
    const rawCreatedAt = (input as { createdAt?: unknown }).createdAt;
    const createdAt =
      typeof rawCreatedAt === 'string' && !Number.isNaN(new Date(rawCreatedAt).getTime())
        ? new Date(rawCreatedAt).toISOString()
        : now;

    const bookmark: Bookmark = {
      id,
      url: normalizedUrl,
      title: input.title || normalizedUrl || (kind === 'image' ? 'Saved Image' : 'Untitled Note'),
      description: input.description || '',
      notes: input.notes || '',
      faviconUrl: storedFavicon || defaultFavicon,
      previewImageUrl: input.previewImageUrl || '',
      tags: input.tags || [],
      collectionId: input.collectionId || null,
      isVault: isVaultItem,
      isArchived: input.isArchived || false,
      isFavorite: input.isFavorite || false,
      isPinned: input.isPinned || false,
      createdAt,
      updatedAt: now,
      deletedAt: null,
      versionClock: {},
      ...(input.readerContent ? { readerContent: input.readerContent } : {}),
      ...(input.highlights ? { highlights: input.highlights } : {}),
      ...(input.archiveSnapshot ? { archiveSnapshot: input.archiveSnapshot } : {}),
      ...(input.linkHealth ? { linkHealth: input.linkHealth } : {}),
      ...(kind ? { kind } : {}),
      ...(input.textFormat ? { textFormat: input.textFormat } : {}),
      ...(input.noteBody !== undefined ? { noteBody: input.noteBody } : {}),
      ...(safeEmbeddedImage ? { embeddedImage: safeEmbeddedImage } : {}),
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
    };

    // Auto-register any new tags
    if (Array.isArray(input.tags)) {
      for (const t of input.tags) {
        const clean = t.trim().toLowerCase();
        if (clean && !this.tags.some((x) => x.name.toLowerCase() === clean)) {
          this.addTag(clean);
        }
      }
    }

    if (isVaultItem && !this.vaultSession.isUnlocked()) {
      throw new Error('Unlock Private Vault before adding Vault items.');
    }

    const key = isVaultItem
      ? this.vaultSession.getVaultMasterKey()!
      : this.masterKey;

    const { delta, updatedBookmark } = this.mutationLog.recordBookmarkMutation({
      bookmark,
      key,
      deviceId: this.deviceId,
    });

    const bookmarkWithEnvelope = isVaultItem
      ? { ...updatedBookmark, ciphertext: delta.ciphertext, nonce: delta.nonce }
      : updatedBookmark;

    this.pendingDeltas.push(delta);
    this.bookmarks = [bookmarkWithEnvelope, ...this.bookmarks];

    this.persistBookmarks([bookmarkWithEnvelope.id]);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.persistTombstones();
    if (isVaultItem && this.vaultSession.isUnlocked()) {
      this.armAutoLockTimer();
    }
    this.notify();
    this.triggerGistAutoBackup();

    return bookmarkWithEnvelope;
  }

  public updateBookmark(id: string, input: UpdateBookmarkInput): Bookmark | null {
    const existingIndex = this.bookmarks.findIndex((b) => b.id === id);
    if (existingIndex < 0) return null;

    const existing = this.bookmarks[existingIndex]!;
    if ((existing.isVault || Boolean(input.isVault)) && !this.vaultSession.isUnlocked()) {
      return null;
    }

    // Auto-register any new tags
    if (Array.isArray(input.tags)) {
      for (const t of input.tags) {
        const clean = t.trim().toLowerCase();
        if (clean && !this.tags.some((x) => x.name.toLowerCase() === clean)) {
          this.addTag(clean);
        }
      }
    }

    const nextUrl = input.url !== undefined ? input.url : existing.url;
    const nextFavicon = nextUrl
      ? sanitizeFaviconUrl(
          input.faviconUrl !== undefined ? input.faviconUrl : existing.faviconUrl,
          nextUrl,
        )
      : '';
    const nextEmbedded =
      input.embeddedImage !== undefined
        ? isSafeEmbeddedImageDataUri(input.embeddedImage) || undefined
        : existing.embeddedImage;

    const updated: Bookmark = {
      ...existing,
      ...input,
      faviconUrl: nextFavicon,
      ...(nextEmbedded !== undefined ? { embeddedImage: nextEmbedded } : {}),
    };

    const key =
      updated.isVault && this.vaultSession.isUnlocked()
        ? this.vaultSession.getVaultMasterKey()!
        : this.masterKey;

    const isVaultFlagChanged = Boolean(existing.isVault) !== Boolean(updated.isVault);
    const { delta, updatedBookmark } = isVaultFlagChanged
      ? this.mutationLog.recordBookmarkMutation({
          bookmark: updated,
          previousBookmark: existing,
          key,
          deviceId: this.deviceId,
        })
      : this.mutationLog.recordBookmarkPatchMutation({
          previousBookmark: existing,
          bookmark: updated,
          key,
          deviceId: this.deviceId,
        });

    let bookmarkWithEnvelope: Bookmark = updatedBookmark;
    if (
      updated.isVault &&
      this.vaultSession.isUnlocked() &&
      (updated.url || updated.noteBody || updated.embeddedImage)
    ) {
      const sealed = this.vaultSession.seal(updatedBookmark);
      bookmarkWithEnvelope = {
        ...updatedBookmark,
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
      } as Bookmark;
    } else if (updated.isVault && isVaultFlagChanged) {
      bookmarkWithEnvelope = {
        ...updatedBookmark,
        ciphertext: delta.ciphertext,
        nonce: delta.nonce,
      } as Bookmark;
    }

    this.sealedVaultEnvelopes.delete(updatedBookmark.id);
    this.bookmarks = [
      ...this.bookmarks.slice(0, existingIndex),
      bookmarkWithEnvelope,
      ...this.bookmarks.slice(existingIndex + 1),
    ];

    this.pendingDeltas.push(delta);
    // When moving an item from plaintext into the Private Vault (false -> true),
    // emit a masterKey-sealed redirect tombstone so locked peers drop the plaintext copy.
    if (!existing.isVault && updated.isVault) {
      const redirectDelta = this.mutationLog.recordVaultRedirectMutation({
        entityId: updatedBookmark.id,
        masterKey: this.masterKey,
        deviceId: this.deviceId,
        hlc: updatedBookmark.fieldClocks?.['isVault'] ?? this.mutationLog.getHlc(),
        vectorClock: updatedBookmark.versionClock,
      });
      this.pendingDeltas.push(redirectDelta);
    }
    this.persistBookmarks([updatedBookmark.id]);
    this.persist('pendingDeltas', this.pendingDeltas);
    if (updated.isVault && this.vaultSession.isUnlocked()) {
      this.armAutoLockTimer();
    }
    this.notify();
    this.triggerGistAutoBackup();

    return updatedBookmark;
  }

  private getMutableBookmarkGuard(bookmark: Bookmark): string | null {
    if (bookmark.isVault && !this.vaultSession.isUnlocked()) {
      return 'Unlock Private Vault before editing Vault items.';
    }
    return null;
  }

  public addHighlight(
    bookmarkId: string,
    input: AddHighlightInput,
  ): HighlightMutationResult {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!input.text || !input.text.trim()) {
      return { success: false, error: 'Highlight text is required.' };
    }

    const nextHighlights = addHighlightToList(existing.highlights, input);
    if (nextHighlights.length === (existing.highlights?.length ?? 0)) {
      return { success: true, bookmark: existing };
    }
    const updated = this.updateBookmark(bookmarkId, { highlights: nextHighlights });
    return updated
      ? { success: true, bookmark: updated }
      : { success: false, error: 'Bookmark not found.' };
  }

  public updateHighlight(
    bookmarkId: string,
    highlightId: string,
    updates: UpdateHighlightInput,
  ): HighlightMutationResult {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!existing.highlights?.some((item) => item.id === highlightId)) {
      return { success: false, error: 'Highlight not found.' };
    }
    if (updates.text !== undefined && !updates.text.trim()) {
      return { success: false, error: 'Highlight text is required.' };
    }
    const nextHighlights = updateHighlightInList(
      existing.highlights,
      highlightId,
      updates,
    );
    const updated = this.updateBookmark(bookmarkId, { highlights: nextHighlights });
    return updated
      ? { success: true, bookmark: updated }
      : { success: false, error: 'Bookmark not found.' };
  }

  public removeHighlight(
    bookmarkId: string,
    highlightId: string,
  ): HighlightMutationResult {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!existing.highlights?.some((item) => item.id === highlightId)) {
      return { success: false, error: 'Highlight not found.' };
    }
    const nextHighlights = removeHighlightFromList(existing.highlights, highlightId);
    const updated = this.updateBookmark(bookmarkId, { highlights: nextHighlights });
    return updated
      ? { success: true, bookmark: updated }
      : { success: false, error: 'Bookmark not found.' };
  }

  private async uploadEncryptedBookmarkBlob(
    bookmarkId: string,
    kind: 'reader' | 'archive',
    payload: unknown,
    isVault: boolean,
  ): Promise<EncryptedBlobRef | null> {
    if (!this.authToken || !this.getSyncServerUrl()) return null;
    if (isVault && !this.vaultSession.isUnlocked()) return null;
    const key = isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
    const recordKey = deriveRecordKey(key, `${bookmarkId}:${kind}`);
    const sealed = sealRecord(recordKey, payload, buildDeltaAad(`${kind}_blob`, bookmarkId));
    const body = JSON.stringify(sealed);
    const bodyBytes = new TextEncoder().encode(body);
    const sha256Hex = uint8ArrayToHex(sha256(bodyBytes));
    const presigned = await this.relayTransport.presignUpload({
      kind: 'blob',
      sha256: sha256Hex,
      byteLength: bodyBytes.byteLength,
    });
    if (!presigned.success || !presigned.blobKey || !presigned.uploadUrl) {
      return null;
    }
    const fetchFn =
      ((this.relayTransport as unknown as { fetchFn?: typeof fetch }).fetchFn) || globalThis.fetch;
    try {
      const putRes = await fetchFn(presigned.uploadUrl, {
        method: 'PUT',
        headers: presigned.requiredHeaders,
        body,
        ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? { signal: AbortSignal.timeout(25_000) }
          : {}),
      });
      if (!putRes.ok) return null;
    } catch {
      return null;
    }
    return {
      blobKey: presigned.blobKey,
      sha256: sha256Hex,
      byteLength: bodyBytes.byteLength,
      nonce: sealed.nonce,
    };
  }

  private async downloadEncryptedBookmarkBlob<T>(
    bookmarkId: string,
    kind: 'reader' | 'archive',
    ref: EncryptedBlobRef,
    isVault: boolean,
  ): Promise<T | null> {
    if (!this.authToken || !this.getSyncServerUrl()) return null;
    if (isVault && !this.vaultSession.isUnlocked()) return null;
    const presigned = await this.relayTransport.presignDownload([ref.blobKey]);
    const url = presigned.urls?.[ref.blobKey];
    if (!presigned.success || !url) return null;
    const downloaded = await this.relayTransport.downloadFromUrl(url);
    if (!downloaded.success || !downloaded.body) return null;
    let envelope: { ciphertext?: unknown; nonce?: unknown };
    try {
      envelope = JSON.parse(downloaded.body) as { ciphertext?: unknown; nonce?: unknown };
    } catch {
      return null;
    }
    if (typeof envelope.ciphertext !== 'string' || typeof envelope.nonce !== 'string') {
      return null;
    }
    const key = isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
    const recordKey = deriveRecordKey(key, `${bookmarkId}:${kind}`);
    const unsealed = unsealRecord<T>(
      recordKey,
      envelope.ciphertext,
      envelope.nonce,
      buildDeltaAad(`${kind}_blob`, bookmarkId),
    );
    return unsealed.data;
  }

  public async ensureBookmarkReaderLoaded(bookmarkId: string): Promise<Bookmark | null> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return null;
    if (existing.readerContent || !existing.readerBlob) return existing;
    if (existing.isVault && !this.vaultSession.isUnlocked()) return null;
    const loaded = await this.downloadEncryptedBookmarkBlob<ReaderContent>(
      existing.id,
      'reader',
      existing.readerBlob,
      existing.isVault,
    );
    if (!loaded) return existing;
    const latest = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!latest || (latest.isVault && !this.vaultSession.isUnlocked())) return null;
    const hydrated: Bookmark = { ...latest, readerContent: loaded };
    this.bookmarks = this.bookmarks.map((b) => (b.id === bookmarkId ? hydrated : b));
    this.persistBookmarks([bookmarkId]);
    this.notify();
    return hydrated;
  }

  public async ensureBookmarkArchiveLoaded(bookmarkId: string): Promise<Bookmark | null> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return null;
    if (existing.archiveSnapshot || !existing.archiveBlob) return existing;
    if (existing.isVault && !this.vaultSession.isUnlocked()) return null;
    const loaded = await this.downloadEncryptedBookmarkBlob<ArchiveSnapshot>(
      existing.id,
      'archive',
      existing.archiveBlob,
      existing.isVault,
    );
    if (!loaded) return existing;
    const latest = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!latest || (latest.isVault && !this.vaultSession.isUnlocked())) return null;
    const hydrated: Bookmark = { ...latest, archiveSnapshot: loaded };
    this.bookmarks = this.bookmarks.map((b) => (b.id === bookmarkId ? hydrated : b));
    this.persistBookmarks([bookmarkId]);
    this.notify();
    return hydrated;
  }

  /**
   * Sanitizes, gzips, encrypts (AAD-bound), and persists a full-page HTML archive
   * snapshot for a bookmark. Stores binary ciphertext in R2 when available and
   * requested, falling back cleanly to the dedicated local IndexedDB archive store.
   * Private Vault items strictly use the Vault Master Key and never leave the device
   * via server scraping.
   */
  public async saveFullArchiveHtml(
    bookmarkId: string,
    rawHtml: string,
    options: {
      source: FullArchiveMeta['source'];
      finalUrl?: string;
      title?: string;
      truncatedAssets?: number;
      preferCloud?: boolean;
    },
  ): Promise<{ success: boolean; meta?: FullArchiveMeta; error?: string }> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing || existing.deletedAt) {
      return { success: false, error: 'Bookmark not found.' };
    }
    if (existing.isVault && !this.vaultSession.isUnlocked()) {
      return { success: false, error: 'Unlock Private Vault before archiving this item.' };
    }

    const sanitized = sanitizeArchivedHtml(rawHtml, {
      title: options.title ?? existing.title,
    });
    if (sanitized.truncated) {
      return {
        success: false,
        error: 'Archived HTML exceeds the 12 MB uncompressed size limit.',
      };
    }

    const encryptionKey = existing.isVault
      ? this.vaultSession.getVaultMasterKey()!
      : this.masterKey;

    const encrypted = await encryptFullArchiveHtml(
      sanitized.html,
      encryptionKey,
      bookmarkId,
      {
        source: options.source,
        storage: 'local',
        finalUrl: options.finalUrl ?? existing.url,
        title: options.title ?? existing.title,
        truncatedAssets: options.truncatedAssets,
      },
    );
    if (!encrypted.success) {
      return { success: false, error: encrypted.error };
    }

    let finalMeta = encrypted.meta;

    // Attempt binary R2 upload when authenticated & requested (graceful fallback to local IndexedDB).
    if (options.preferCloud !== false && this.authToken && this.getSyncServerUrl()) {
      const presigned = await this.relayTransport.presignUpload({
        kind: 'blob',
        sha256: finalMeta.sha256,
        byteLength: finalMeta.byteLength,
      });
      if (presigned.success && presigned.blobKey && presigned.uploadUrl) {
        const fetchFn =
          (this.relayTransport as unknown as { fetchFn?: typeof fetch }).fetchFn ||
          globalThis.fetch;
        try {
          const uploadCopy = new Uint8Array(encrypted.ciphertextBytes.byteLength);
          uploadCopy.set(encrypted.ciphertextBytes);
          const putRes = await fetchFn(presigned.uploadUrl, {
            method: 'PUT',
            headers: {
              ...(presigned.requiredHeaders ?? {}),
              'Content-Type': 'application/octet-stream',
            },
            body: uploadCopy,
            ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? { signal: AbortSignal.timeout(25_000) }
              : {}),
          });
          if (putRes.ok) {
            finalMeta = {
              ...finalMeta,
              storage: 'r2',
              blobKey: presigned.blobKey,
            };
          }
        } catch {
          // R2 unavailable — keep local copy cleanly.
        }
      }
    }

    try {
      await this.archiveBlobStore.put(bookmarkId, encrypted.ciphertextBytes);
    } catch (err) {
      if (finalMeta.storage !== 'r2') {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Failed to store archive locally.',
        };
      }
    }

    this.updateBookmark(bookmarkId, { fullArchive: finalMeta });
    return { success: true, meta: finalMeta };
  }

  /**
   * Loads, verifies SHA-256 integrity, decrypts, and decompresses the full-page
   * HTML snapshot for a bookmark (checking local IndexedDB cache first, then R2).
   */
  public async loadFullArchiveHtml(
    bookmarkId: string,
  ): Promise<{ success: boolean; html?: string; meta?: FullArchiveMeta; error?: string }> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) {
      return { success: false, error: 'Bookmark not found.' };
    }
    if (existing.isVault && !this.vaultSession.isUnlocked()) {
      return { success: false, error: 'Unlock Private Vault to view this archive.' };
    }
    const meta = existing.fullArchive;
    if (!meta) {
      return { success: false, error: 'No full-page archive saved for this bookmark.' };
    }

    let ciphertextBytes = await this.archiveBlobStore.get(bookmarkId).catch(() => null);

    if (!ciphertextBytes && meta.storage === 'r2' && meta.blobKey) {
      if (!this.authToken || !this.getSyncServerUrl()) {
        return {
          success: false,
          error: 'Sign in to download this cloud archive from storage.',
        };
      }
      const presigned = await this.relayTransport.presignDownload([meta.blobKey]);
      const url = presigned.urls?.[meta.blobKey];
      if (!presigned.success || !url) {
        return { success: false, error: 'Could not retrieve cloud archive download link.' };
      }
      const fetchFn =
        (this.relayTransport as unknown as { fetchFn?: typeof fetch }).fetchFn ||
        globalThis.fetch;
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? { signal: AbortSignal.timeout(25_000) }
            : {}),
        });
        if (!res.ok) {
          return { success: false, error: `Cloud archive download failed (${res.status}).` };
        }
        ciphertextBytes = new Uint8Array(await res.arrayBuffer());
        await this.archiveBlobStore.put(bookmarkId, ciphertextBytes).catch(() => {});
      } catch {
        return { success: false, error: 'Network error downloading cloud archive.' };
      }
    }

    if (!ciphertextBytes) {
      return {
        success: false,
        error:
          meta.storage === 'local'
            ? 'This archive is stored locally on another browser/device.'
            : 'Archive payload is missing.',
      };
    }

    const encryptionKey = existing.isVault
      ? this.vaultSession.getVaultMasterKey()!
      : this.masterKey;

    const decrypted = await decryptFullArchiveHtml(
      ciphertextBytes,
      encryptionKey,
      bookmarkId,
      meta,
    );
    if (!decrypted.success) {
      return { success: false, error: decrypted.error };
    }
    return { success: true, html: decrypted.html, meta };
  }

  /**
   * Deletes the local full-page archive binary and clears metadata on the bookmark.
   */
  public async deleteFullArchive(bookmarkId: string): Promise<{ success: boolean }> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false };
    await this.archiveBlobStore.delete(bookmarkId).catch(() => {});
    this.updateBookmark(bookmarkId, { fullArchive: undefined });
    return { success: true };
  }

  /**
   * Clears all locally cached encrypted full-page archive binaries.
   */
  public async clearLocalArchives(): Promise<void> {
    await this.archiveBlobStore.clear().catch(() => {});
  }

  /**
   * Fetches the bookmark page directly from its origin and stores extracted
   * reader-mode content locally with the bookmark.
   */
  public async captureBookmarkReader(
    bookmarkId: string,
    options: CapturePageOptions = {},
  ): Promise<ReaderCaptureResult> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!existing.url) return { success: false, error: 'Bookmark URL is missing.' };

    const result = await captureReaderContent(existing.url, options);
    if (!result.success || !result.readerContent) {
      return { success: false, error: result.error ?? 'Failed to capture reader content.' };
    }
    // Re-check after the async fetch: the Vault may have locked or the
    // bookmark may have been removed while the request was in flight.
    const latest = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!latest) return { success: false, error: 'Bookmark not found.' };
    const latestGuard = this.getMutableBookmarkGuard(latest);
    if (latestGuard) return { success: false, error: latestGuard };

    const updateInput: UpdateBookmarkInput = {
      readerContent: result.readerContent,
    };
    if (JSON.stringify(result.readerContent).length > 128_000) {
      const ref = await this.uploadEncryptedBookmarkBlob(
        latest.id,
        'reader',
        result.readerContent,
        latest.isVault,
      );
      if (ref) updateInput.readerBlob = ref;
      else updateInput.readerBlob = undefined;
    } else if (latest.readerBlob) {
      updateInput.readerBlob = undefined;
    }

    const updated = this.updateBookmark(bookmarkId, updateInput);
    return updated
      ? { success: true, bookmark: updated }
      : { success: false, error: 'Bookmark not found.' };
  }

  /**
   * Captures an offline-readable archive snapshot and updates link health for
   * the bookmark. On fetch failure, records broken/unreachable health.
   */
  public async archiveBookmark(
    bookmarkId: string,
    options: CapturePageOptions = {},
  ): Promise<ReaderCaptureResult> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!existing.url) return { success: false, error: 'Bookmark URL is missing.' };

    const result = await captureArchiveForUrl(existing.url, options);
    const checkedAt = (options.now ?? new Date()).toISOString();

    // Re-check after the async fetch: the Vault may have locked or the
    // bookmark may have been removed while the request was in flight.
    const latest = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!latest) return { success: false, error: 'Bookmark not found.' };
    const latestGuard = this.getMutableBookmarkGuard(latest);
    if (latestGuard) return { success: false, error: latestGuard };

    if (!result.success || !result.archiveSnapshot) {
      const status: LinkHealth['status'] =
        result.statusCode !== undefined
          ? result.statusCode >= 500
            ? 'unreachable'
            : result.statusCode >= 400
              ? 'broken'
              : result.statusCode >= 300
                ? 'redirect'
                : result.statusCode >= 200
                  ? 'ok'
                  : 'unknown'
          : 'unreachable';
      const linkHealth = applyLinkHealthResult(latest.linkHealth, {
        status,
        ...(result.statusCode !== undefined ? { statusCode: result.statusCode } : {}),
        ...(result.finalUrl ? { finalUrl: result.finalUrl } : {}),
        checkedAt,
        error: (result.error ?? 'Failed to archive page.').slice(0, 512),
        consecutiveFailures: 0,
      });
      const updated = this.updateBookmark(bookmarkId, { linkHealth });
      return {
        success: false,
        error: result.error ?? 'Failed to archive page.',
        ...(updated ? { bookmark: updated } : {}),
      };
    }

    const finalUrl = result.finalUrl ?? latest.url;
    const status: LinkHealth['status'] = finalUrl !== latest.url ? 'redirect' : 'ok';
    const linkHealth = applyLinkHealthResult(latest.linkHealth, {
      status,
      ...(result.statusCode !== undefined ? { statusCode: result.statusCode } : {}),
      finalUrl,
      checkedAt,
      consecutiveFailures: 0,
    });
    const updateInput: UpdateBookmarkInput = {
      archiveSnapshot: result.archiveSnapshot,
      linkHealth,
    };
    if (JSON.stringify(result.archiveSnapshot).length > 128_000) {
      const ref = await this.uploadEncryptedBookmarkBlob(
        latest.id,
        'archive',
        result.archiveSnapshot,
        latest.isVault,
      );
      if (ref) updateInput.archiveBlob = ref;
      else updateInput.archiveBlob = undefined;
    } else if (latest.archiveBlob) {
      updateInput.archiveBlob = undefined;
    }
    if (!latest.readerContent && result.readerContent) {
      updateInput.readerContent = result.readerContent;
      if (JSON.stringify(result.readerContent).length > 128_000) {
        const ref = await this.uploadEncryptedBookmarkBlob(
          latest.id,
          'reader',
          result.readerContent,
          latest.isVault,
        );
        if (ref) updateInput.readerBlob = ref;
      }
    }
    const updated = this.updateBookmark(bookmarkId, updateInput);
    return updated
      ? { success: true, bookmark: updated }
      : { success: false, error: 'Bookmark not found.' };
  }

  /**
   * Checks link health locally by contacting the bookmark URL directly.
   */
  public async checkBookmarkLink(
    bookmarkId: string,
    options: { fetchFn?: typeof fetch; timeoutMs?: number; now?: Date } = {},
  ): Promise<LinkHealthMutationResult> {
    const existing = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!existing) return { success: false, error: 'Bookmark not found.' };
    const guard = this.getMutableBookmarkGuard(existing);
    if (guard) return { success: false, error: guard };
    if (!existing.url) return { success: false, error: 'Bookmark URL is missing.' };

    const result = await checkLinkHealth(existing.url, options);
    // Re-check after the async check so a locked Vault item is never modified.
    const latest = this.bookmarks.find((b) => b.id === bookmarkId);
    if (!latest) return { success: false, error: 'Bookmark not found.' };
    const latestGuard = this.getMutableBookmarkGuard(latest);
    if (latestGuard) return { success: false, error: latestGuard };
    const linkHealth = applyLinkHealthResult(latest.linkHealth, result.linkHealth);
    const updated = this.updateBookmark(bookmarkId, { linkHealth });
    if (!updated) return { success: false, error: 'Bookmark not found.' };
    return { success: true, bookmark: updated, linkHealth };
  }

  /**
   * Merges duplicate bookmarks into a primary record and soft-deletes the
   * duplicates. Vault and library items are never merged across boundaries,
   * and locked Vault items are rejected.
   */
  public mergeDuplicateBookmarks(
    primaryId: string,
    duplicateIds: readonly string[],
  ): DuplicateMergeResult {
    const primary = this.bookmarks.find((b) => b.id === primaryId);
    if (!primary || primary.deletedAt) {
      return { success: false, error: 'Primary bookmark not found.' };
    }
    const guard = this.getMutableBookmarkGuard(primary);
    if (guard) return { success: false, error: guard };

    const uniqueDuplicateIds = Array.from(
      new Set(duplicateIds.filter((id) => id && id !== primaryId)),
    );
    if (uniqueDuplicateIds.length === 0) {
      return { success: false, error: 'Select at least one duplicate bookmark to merge.' };
    }

    const duplicates: Bookmark[] = [];
    for (const duplicateId of uniqueDuplicateIds) {
      const duplicate = this.bookmarks.find((b) => b.id === duplicateId);
      if (!duplicate || duplicate.deletedAt) {
        return { success: false, error: 'Duplicate bookmark not found.' };
      }
      if (duplicate.isVault !== primary.isVault) {
        return {
          success: false,
          error: 'Cannot merge Vault and library bookmarks.',
        };
      }
      const duplicateGuard = this.getMutableBookmarkGuard(duplicate);
      if (duplicateGuard) return { success: false, error: duplicateGuard };
      duplicates.push(duplicate);
    }

    const mergedFields = mergeDuplicateBookmarkRecords(primary, duplicates);
    const updated = this.updateBookmark(primaryId, mergedFields);
    if (!updated) {
      return { success: false, error: 'Primary bookmark not found.' };
    }

    const mergedIds: string[] = [];
    for (const duplicate of duplicates) {
      if (this.deleteBookmark(duplicate.id)) {
        mergedIds.push(duplicate.id);
      }
    }
    return {
      success: true,
      bookmark: this.getBookmark(primaryId) ?? updated,
      mergedIds,
    };
  }

  public deleteBookmark(id: string): boolean {
    const existingIndex = this.bookmarks.findIndex((b) => b.id === id);
    if (existingIndex < 0) return false;

    const b = this.bookmarks[existingIndex]!;
    if (b.deletedAt) return false;
    if (b.isVault && !this.vaultSession.isUnlocked()) return false;

    const key = b.isVault
      ? this.vaultSession.getVaultMasterKey()!
      : this.masterKey;

    const { delta, updatedBookmark } = this.mutationLog.recordBookmarkMutation({
      bookmark: b,
      previousBookmark: b,
      key,
      deviceId: this.deviceId,
      isDeleted: true,
    });

    // Soft-delete: retain the record with deletedAt for Trash / Undo while
    // still emitting a tombstone delta so other devices drop it.
    const bookmarkWithEnvelope = b.isVault
      ? { ...updatedBookmark, ciphertext: delta.ciphertext, nonce: delta.nonce }
      : updatedBookmark;

    this.bookmarks = [
      ...this.bookmarks.slice(0, existingIndex),
      bookmarkWithEnvelope,
      ...this.bookmarks.slice(existingIndex + 1),
    ];
    this.pendingDeltas.push(delta);

    this.persistBookmarks([bookmarkWithEnvelope.id]);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.persistTombstones();
    if (b.isVault && this.vaultSession.isUnlocked()) {
      this.armAutoLockTimer();
    }
    this.notify();
    this.triggerGistAutoBackup();

    return true;
  }

  public restoreBookmark(id: string): Bookmark | null {
    const existingIndex = this.bookmarks.findIndex((b) => b.id === id);
    if (existingIndex < 0) return null;

    const existing = this.bookmarks[existingIndex]!;
    if (!existing.deletedAt) return existing;
    if (existing.isVault && !this.vaultSession.isUnlocked()) return null;

    const restored: Bookmark = {
      ...existing,
      deletedAt: null,
    };

    const key = restored.isVault
      ? this.vaultSession.getVaultMasterKey()!
      : this.masterKey;

    // Remove the old tombstone first so the revival delta is accepted locally
    // and by peers (LWW compares updatedAt with the recorded tombstone time).
    this.mutationLog.clearTombstone(id);

    const { delta, updatedBookmark } = this.mutationLog.recordBookmarkMutation({
      bookmark: restored,
      previousBookmark: existing,
      key,
      deviceId: this.deviceId,
      isDeleted: false,
    });

    const bookmarkWithEnvelope = restored.isVault
      ? { ...updatedBookmark, ciphertext: delta.ciphertext, nonce: delta.nonce }
      : updatedBookmark;

    this.bookmarks = [
      ...this.bookmarks.slice(0, existingIndex),
      bookmarkWithEnvelope,
      ...this.bookmarks.slice(existingIndex + 1),
    ];
    this.pendingDeltas.push(delta);

    this.persistBookmarks([bookmarkWithEnvelope.id]);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.persistTombstones();
    if (restored.isVault && this.vaultSession.isUnlocked()) {
      this.armAutoLockTimer();
    }
    this.notify();
    this.triggerGistAutoBackup();

    return bookmarkWithEnvelope;
  }

  public purgeBookmark(id: string): boolean {
    const existingIndex = this.bookmarks.findIndex((b) => b.id === id);
    if (existingIndex < 0) return false;

    const b = this.bookmarks[existingIndex]!;
    if (this.getMutableBookmarkGuard(b)) return false;

    const key = b.isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
    const { delta } = this.mutationLog.recordBookmarkMutation({
      bookmark: b,
      previousBookmark: b,
      key,
      deviceId: this.deviceId,
      isDeleted: true,
      isPurged: true,
    });
    this.pendingDeltas = [...this.pendingDeltas, delta];
    this.persist('pendingDeltas', this.pendingDeltas);

    this.bookmarks = this.bookmarks.filter((item) => item.id !== id);
    this.sealedVaultEnvelopes.delete(id);

    this.persistBookmarks([id]);
    this.persistTombstones();
    this.notify();
    this.triggerGistAutoBackup();

    return true;
  }

  public emptyTrash(): number {
    const trashed = this.bookmarks.filter(
      (b) => Boolean(b.deletedAt) && (!b.isVault || this.vaultSession.isUnlocked()),
    );
    if (trashed.length === 0) return 0;

    const purgedIds = new Set<string>();
    const newDeltas: SyncDelta[] = [];
    for (const b of trashed) {
      const key = b.isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
      const { delta } = this.mutationLog.recordBookmarkMutation({
        bookmark: b,
        previousBookmark: b,
        key,
        deviceId: this.deviceId,
        isDeleted: true,
        isPurged: true,
      });
      newDeltas.push(delta);
      purgedIds.add(b.id);
      this.sealedVaultEnvelopes.delete(b.id);
    }
    this.bookmarks = this.bookmarks.filter((b) => !purgedIds.has(b.id));
    this.pendingDeltas = [...this.pendingDeltas, ...newDeltas];

    this.persistBookmarks(Array.from(purgedIds));
    this.persistTombstones();
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    this.triggerGistAutoBackup();

    return trashed.length;
  }

  public bulkUpdateBookmarks(ids: string[], input: UpdateBookmarkInput): Bookmark[] {
    const updated: Bookmark[] = [];
    for (const id of ids) {
      const result = this.updateBookmark(id, input);
      if (result) updated.push(result);
    }
    return updated;
  }

  public bulkDeleteBookmarks(ids: string[]): number {
    let count = 0;
    for (const id of ids) {
      if (this.deleteBookmark(id)) count++;
    }
    return count;
  }

  public bulkRestoreBookmarks(ids: string[]): Bookmark[] {
    const restored: Bookmark[] = [];
    for (const id of ids) {
      const result = this.restoreBookmark(id);
      if (result) restored.push(result);
    }
    return restored;
  }

  public bulkPurgeBookmarks(ids: string[]): number {
    let count = 0;
    for (const id of ids) {
      if (this.purgeBookmark(id)) count++;
    }
    return count;
  }

  public addTag(name: string, color = '#0891b2'): Tag {
    const trimmed = name.trim().toLowerCase();
    const existing = this.tags.find((t) => t.name === trimmed);
    if (existing) return existing;

    const newTag: Tag = {
      id: deriveTagId(trimmed),
      name: trimmed,
      color,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.tags.push(newTag);
    this.persist('tags', this.tags);
    const delta = this.mutationLog.recordTagMutation({
      tag: newTag,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    this.pendingDeltas.push(delta);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    return newTag;
  }

  public deleteTag(target: string): boolean {
    const lowerTarget = target.toLowerCase();
    const removedTags = this.tags.filter(
      (t) => t.id === target || t.name.toLowerCase() === lowerTarget,
    );
    if (removedTags.length === 0) return false;

    const removedNames = new Set(removedTags.map((t) => t.name.toLowerCase()));
    removedNames.add(lowerTarget);

    this.tags = this.tags.filter(
      (t) => t.id !== target && t.name.toLowerCase() !== lowerTarget,
    );

    for (const tag of removedTags) {
      const tagDelta = this.mutationLog.recordTagMutation({
        tag,
        masterKey: this.masterKey,
        deviceId: this.deviceId,
        isDeleted: true,
      });
      this.pendingDeltas.push(tagDelta);
    }

    let bookmarksChanged = false;
    const changedBookmarkIds: string[] = [];
    this.bookmarks = this.bookmarks.map((b) => {
      if (b.tags.some((t) => removedNames.has(t.toLowerCase()))) {
        const cleaned: Bookmark = {
          ...b,
          tags: b.tags.filter((t) => !removedNames.has(t.toLowerCase())),
        };
        bookmarksChanged = true;
        changedBookmarkIds.push(b.id);
        this.sealedVaultEnvelopes.delete(b.id);
        if (!cleaned.isVault || this.vaultSession.isUnlocked()) {
          const key = cleaned.isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
          const { delta, updatedBookmark } = this.mutationLog.recordBookmarkPatchMutation({
            previousBookmark: b,
            bookmark: cleaned,
            key,
            deviceId: this.deviceId,
          });
          this.pendingDeltas.push(delta);
          return updatedBookmark;
        }
        return cleaned;
      }
      return b;
    });

    if (bookmarksChanged) {
      this.persistBookmarks(changedBookmarkIds);
    }
    this.persist('tags', this.tags);
    this.persistTombstones();
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    return true;
  }

  public addCollection(
    name: string,
    color?: string,
    parentId: string | null = null,
    description?: string,
    icon?: string,
    folderKind?: CollectionFolderKind,
  ): Collection {
    const trimmed = name.trim();
    const normalizedParentId = parentId || null;
    const existing = this.collections.find(
      (c) =>
        c.name.toLowerCase() === trimmed.toLowerCase() &&
        (c.parentId || null) === normalizedParentId,
    );
    if (existing) return existing;

    // Never accept a dangling parentId; fall back to root.
    const resolvedParentId =
      normalizedParentId && this.collections.some((c) => c.id === normalizedParentId)
        ? normalizedParentId
        : null;

    const assignedColor = getCollectionColor(trimmed, color);
    const normalizedIcon = normalizeCollectionIcon(icon);
    const siblingCount = this.collections.filter(
      (c) => (c.parentId || null) === resolvedParentId,
    ).length;

    const newCol: Collection = {
      id: deriveCollectionId(trimmed, resolvedParentId),
      name: trimmed,
      ...(description ? { description } : {}),
      color: assignedColor,
      ...(normalizedIcon ? { icon: normalizedIcon } : {}),
      ...(folderKind ? { folderKind } : {}),
      parentId: resolvedParentId,
      sortOrder: siblingCount,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    this.collections.push(newCol);

    const delta = this.mutationLog.recordCollectionMutation({
      collection: newCol,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });

    this.pendingDeltas.push(delta);
    this.persist('collections', this.collections);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    this.triggerGistAutoBackup();

    return newCol;
  }

  public updateCollection(
    id: string,
    updates: Partial<
      Pick<Collection, 'name' | 'color' | 'description' | 'parentId' | 'sortOrder' | 'folderKind'>
    > & { icon?: string | null },
  ): Collection | null {
    const existingIndex = this.collections.findIndex((c) => c.id === id);
    if (existingIndex < 0) return null;

    const existing = this.collections[existingIndex]!;
    const nextParentId =
      updates.parentId !== undefined ? updates.parentId || null : existing.parentId || null;

    if (nextParentId !== null) {
      if (nextParentId === id) return null;
      if (!this.collections.some((c) => c.id === nextParentId)) return null;
      if (getCollectionDescendantIds(this.collections, id).includes(nextParentId)) return null;
    }

    const trimmedName = updates.name !== undefined ? updates.name.trim() : existing.name;
    if (!trimmedName) return null;

    const { icon: rawIcon, ...restUpdates } = updates;
    const baseUpdated: Collection = {
      ...existing,
      ...restUpdates,
      name: trimmedName,
      parentId: nextParentId,
      updatedAt: new Date().toISOString(),
    };

    let updated: Collection = baseUpdated;
    if (rawIcon === null || rawIcon === '') {
      const { icon: _removed, ...withoutIcon } = baseUpdated;
      updated = withoutIcon;
    } else if (rawIcon !== undefined) {
      const normalizedIcon = normalizeCollectionIcon(rawIcon);
      if (normalizedIcon) {
        updated = { ...baseUpdated, icon: normalizedIcon };
      } else {
        const { icon: _removed, ...withoutIcon } = baseUpdated;
        updated = withoutIcon;
      }
    }

    this.collections = [
      ...this.collections.slice(0, existingIndex),
      updated,
      ...this.collections.slice(existingIndex + 1),
    ];

    const delta = this.mutationLog.recordCollectionMutation({
      collection: updated,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
    });
    this.pendingDeltas.push(delta);

    this.persist('collections', this.collections);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    this.triggerGistAutoBackup();

    return updated;
  }

  public deleteCollection(id: string): boolean {
    const col = this.collections.find((c) => c.id === id);
    if (!col) return false;

    const childCollections = this.collections.filter((c) => c.parentId === id);
    this.collections = this.collections.filter((c) => c.id !== id).map((c) => {
      if (c.parentId === id) {
        return {
          ...c,
          parentId: col.parentId || null,
          updatedAt: new Date().toISOString(),
        };
      }
      return c;
    });

    // Persist reparented child collections with sync deltas.
    for (const child of this.collections.filter((c) =>
      childCollections.some((ch) => ch.id === c.id),
    )) {
      const childDelta = this.mutationLog.recordCollectionMutation({
        collection: child,
        masterKey: this.masterKey,
        deviceId: this.deviceId,
      });
      this.pendingDeltas.push(childDelta);
    }

    const affectedBookmarkIds: string[] = [];
    const patchDeltas: SyncDelta[] = [];
    this.bookmarks = this.bookmarks.map((b) => {
      if (b.collectionId === id) {
        affectedBookmarkIds.push(b.id);
        const cleared: Bookmark = { ...b, collectionId: null };
        if (!b.isVault || this.vaultSession.isUnlocked()) {
          const key = b.isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
          const { delta: patchDelta, updatedBookmark } = this.mutationLog.recordBookmarkPatchMutation({
            previousBookmark: b,
            bookmark: cleared,
            key,
            deviceId: this.deviceId,
          });
          patchDeltas.push(patchDelta);
          this.sealedVaultEnvelopes.delete(b.id);
          return updatedBookmark;
        }
        return cleared;
      }
      return b;
    });

    const feedDeltas: SyncDelta[] = [];
    this.feedSources = this.feedSources.map((fs) => {
      if (fs.folderId !== id) return fs;
      const unfiled: FeedSource = {
        ...fs,
        folderId: null,
        updatedAt: new Date().toISOString(),
      };
      const feedDelta = this.mutationLog.recordFeedSourceMutation({
        feedSource: unfiled,
        masterKey: this.masterKey,
        deviceId: this.deviceId,
      });
      feedDeltas.push(feedDelta);
      return unfiled;
    });

    const delta = this.mutationLog.recordCollectionMutation({
      collection: col,
      masterKey: this.masterKey,
      deviceId: this.deviceId,
      isDeleted: true,
    });
    if (feedDeltas.length > 0) {
      this.pendingDeltas.push(...feedDeltas);
      this.persist('feedSources', this.feedSources);
    }

    this.pendingDeltas = [...this.pendingDeltas, ...patchDeltas, delta];
    this.persist('collections', this.collections);
    if (affectedBookmarkIds.length > 0) {
      this.persistBookmarks(affectedBookmarkIds);
    }
    this.persist('pendingDeltas', this.pendingDeltas);
    this.persistTombstones();
    this.notify();
    this.triggerGistAutoBackup();

    return true;
  }

  // --- Key Management ---

  public getMasterKeyBase64(): string {
    return this.masterKeyBase64;
  }

  public setMasterKey(b64: string): { success: boolean; error?: string } {
    try {
      const trimmed = b64.trim();
      const bytes = base64ToUint8Array(trimmed);
      if (bytes.byteLength !== 32) {
        throw new Error('Key must be exactly 32 bytes (256 bits)');
      }
      this.accountEpoch++;
      this.masterKeyBase64 = trimmed;
      this.masterKey = bytes;
      this.storage.setItem(`${this.prefix}masterKey`, trimmed);
      this.sealedVaultEnvelopes.clear();
      this.clearSyncTrackingState();
      this.notify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  private persistSyncCursor(cursor: number): void {
    const safeCursor = Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : 0;
    this.syncCursor = safeCursor;
    this.persist('syncCursor', safeCursor);
  }

  private recordRecentPushedIds(ids: Iterable<string>): void {
    let changed = false;
    for (const id of ids) {
      if (!id || this.recentPushedSet.has(id)) continue;
      this.recentPushedSet.add(id);
      this.recentPushedIds.push(id);
      changed = true;
    }
    if (this.recentPushedIds.length > RECENT_PUSHED_IDS_LIMIT) {
      const overflow = this.recentPushedIds.length - RECENT_PUSHED_IDS_LIMIT;
      const evicted = this.recentPushedIds.splice(0, overflow);
      for (const id of evicted) {
        this.recentPushedSet.delete(id);
      }
      changed = true;
    }
    if (changed) {
      this.persist('recentPushedIds', this.recentPushedIds);
    }
  }

  private clearSyncTrackingState(): void {
    this.syncCursor = 0;
    this.lastServerLatestSeq = null;
    this.lastSyncedAt = null;
    this.lastCompactedSeq = 0;
    this.compactionCooldownUntil = 0;
    this.hasCompletedInitialPull = false;
    this.recentPushedIds = [];
    this.recentPushedSet.clear();
    this.deferredVaultDeltas = [];
    this.persist('syncCursor', 0);
    this.storage.removeItem(`${this.prefix}lastSyncedAt`);
    this.persist('lastCompactedSeq', 0);
    this.persist('hasCompletedInitialPull', false);
    this.persist('recentPushedIds', []);
    this.persist('deferredVaultDeltas', []);
  }

  private chunkDeltasForPush(deltas: SyncDelta[]): SyncDelta[][] {
    if (deltas.length === 0) return [];
    // SyncDelta fields are ASCII (base64 ciphertext/nonce, UUIDs, ISO timestamps),
    // so estimating byte size from lengths avoids O(N) JSON.stringify + TextEncoder work.
    const measureBytes = (delta: SyncDelta): number =>
      delta.ciphertext.length + delta.nonce.length + (delta.authTag?.length ?? 0) + 320;

    const chunks: SyncDelta[][] = [];
    let currentChunk: SyncDelta[] = [];
    let currentBytes = 0;

    for (const delta of deltas) {
      const deltaBytes = measureBytes(delta);
      const exceedsCount = currentChunk.length >= SYNC_PUSH_MAX_COUNT;
      const exceedsBytes = currentChunk.length > 0 && currentBytes + deltaBytes > SYNC_PUSH_MAX_BYTES;
      if (exceedsCount || exceedsBytes) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentBytes = 0;
      }
      currentChunk.push(delta);
      currentBytes += deltaBytes;
    }

    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
    }
    return chunks;
  }

  private async withCrossTabSyncLock<T>(
    fn: () => Promise<T>,
  ): Promise<{ acquired: boolean; value?: T }> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks && typeof locks.request === 'function') {
      let acquired = false;
      let value: T | undefined;
      await locks.request(SYNC_LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        acquired = true;
        value = await fn();
      });
      return { acquired, value };
    }
    return { acquired: true, value: await fn() };
  }

  // --- Synchronization via SyncTransport Seam ---

  public async sync(
    forceFullPush = false,
    options?: { bypassCache?: boolean },
  ): Promise<{
    success: boolean;
    pulledCount: number;
    pushedCount: number;
    skipped?: boolean;
    reason?: 'already_syncing' | 'lock_busy';
    statusCode?: number;
    retryAfterMs?: number;
    upgradeRequired?: boolean;
    error?: string;
  }> {
    if (this.isSyncing) {
      return {
        success: false,
        pulledCount: 0,
        pushedCount: 0,
        skipped: true,
        reason: 'already_syncing',
      };
    }

    const lockResult = await this.withCrossTabSyncLock(async () => {
      const first = await this.runSyncCycle(forceFullPush, options);
      if (
        !first.success &&
        first.statusCode === 401 &&
        this.authToken &&
        this.storage.getItem(`${this.prefix}refreshToken`)
      ) {
        const refreshed = await this.checkAuthSession();
        if (refreshed.success && this.authToken) {
          return this.runSyncCycle(forceFullPush, options);
        }
      }
      return first;
    });
    if (!lockResult.acquired || !lockResult.value) {
      return {
        success: false,
        pulledCount: 0,
        pushedCount: 0,
        skipped: true,
        reason: 'lock_busy',
      };
    }
    return lockResult.value;
  }

  private async runSyncCycle(
    forceFullPush: boolean,
    options?: { bypassCache?: boolean },
  ): Promise<{
    success: boolean;
    pulledCount: number;
    pushedCount: number;
    skipped?: boolean;
    reason?: 'already_syncing' | 'lock_busy';
    statusCode?: number;
    retryAfterMs?: number;
    upgradeRequired?: boolean;
    error?: string;
  }> {
    if (this.isSyncing) {
      return {
        success: false,
        pulledCount: 0,
        pushedCount: 0,
        skipped: true,
        reason: 'already_syncing',
      };
    }
    if (!this.authToken && !this.customTransport && !this.hasCustomFetch) {
      return {
        success: false,
        pulledCount: 0,
        pushedCount: 0,
        skipped: true,
        reason: 'already_syncing',
      };
    }
    this.isSyncing = true;
    const epoch = this.accountEpoch;
    this.notify();

    let pushedCount = 0;
    let pulledCount = 0;
    let syncError: string | undefined;
    let statusCode: number | undefined;
    let retryAfterMs: number | undefined;
    let upgradeRequired = false;
    const transport = this.customTransport || this.relayTransport;

    try {
      const deltasToPush = [...this.pendingDeltas];

      // Full push: package all local non-deleted bookmarks, collections, tags, config, prefs, and purged tombstones
      const hasPurgedClocks = Object.keys(this.mutationLog.getPurgedClocks()).length > 0;
      if (
        forceFullPush &&
        (this.bookmarks.length > 0 ||
          this.collections.length > 0 ||
          this.tags.length > 0 ||
          this.vaultConfig.isConfigured ||
          Boolean(this.userPreferences.updatedAt) ||
          hasPurgedClocks)
      ) {
        const generatedFullDeltas: SyncDelta[] = [];
        for (const b of this.bookmarks) {
          if (b.deletedAt || this.mutationLog.isDeleted(b.id)) continue;
          if (b.isVault && !this.vaultSession.isUnlocked()) continue;
          const key = b.isVault
            ? this.vaultSession.getVaultMasterKey()!
            : this.masterKey;

          const { ciphertext: _ct, nonce: _nc, ...stableBookmark } = b as Bookmark & {
            ciphertext?: string;
            nonce?: string;
          };
          const deltaIdOverride = deriveIdempotentDeltaId(
            'bookmark',
            key,
            JSON.stringify({ deviceId: this.deviceId, bookmark: stableBookmark }),
          );
          const { delta } = this.mutationLog.recordBookmarkMutation({
            bookmark: b,
            previousBookmark: b,
            key,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        for (const col of this.collections) {
          const deltaIdOverride = deriveIdempotentDeltaId(
            'collection',
            this.masterKey,
            JSON.stringify({ deviceId: this.deviceId, collection: col }),
          );
          const delta = this.mutationLog.recordCollectionMutation({
            collection: col,
            masterKey: this.masterKey,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        for (const tag of this.tags) {
          const deltaIdOverride = deriveIdempotentDeltaId(
            'tag',
            this.masterKey,
            JSON.stringify({ deviceId: this.deviceId, tag }),
          );
          const delta = this.mutationLog.recordTagMutation({
            tag,
            masterKey: this.masterKey,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        for (const feedSource of this.feedSources) {
          const deltaIdOverride = deriveIdempotentDeltaId(
            'feed_source',
            this.masterKey,
            JSON.stringify({ deviceId: this.deviceId, feedSource }),
          );
          const delta = this.mutationLog.recordFeedSourceMutation({
            feedSource,
            masterKey: this.masterKey,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        if (this.vaultConfig.isConfigured) {
          const stableVault = { ...this.vaultConfig, failedAttempts: 0 };
          const deltaIdOverride = deriveIdempotentDeltaId(
            'vault_config',
            this.masterKey,
            JSON.stringify({ deviceId: this.deviceId, id: VAULT_CONFIG_ENTITY_ID, vaultConfig: stableVault }),
          );
          const delta = this.mutationLog.recordVaultConfigMutation({
            vaultConfig: this.vaultConfig,
            masterKey: this.masterKey,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        if (this.userPreferences.updatedAt) {
          const deltaIdOverride = deriveIdempotentDeltaId(
            'user_prefs',
            this.masterKey,
            JSON.stringify({ deviceId: this.deviceId, id: USER_PREFS_ENTITY_ID, userPreferences: this.userPreferences }),
          );
          const delta = this.mutationLog.recordUserPreferencesMutation({
            preferences: this.userPreferences,
            masterKey: this.masterKey,
            deviceId: this.deviceId,
            deltaIdOverride,
            preserveClock: true,
          });
          deltasToPush.push(delta);
          generatedFullDeltas.push(delta);
        }

        // Re-emit permanent purge tombstones on full resync so peers that missed an
        // earlier Empty Trash / Delete Forever cannot keep stale items in Trash.
        const purgedEntries = Object.entries(this.mutationLog.getPurgedClocks());
        for (const [entityId, purgeClock] of purgedEntries) {
          if (!purgeClock) continue;
          const purgedAt = new Date(purgeClock.physical).toISOString();
          const recordKey = deriveRecordKey(this.masterKey, entityId);
          const sealed = sealRecord(
            recordKey,
            {
              id: entityId,
              purged: true,
              deletedAt: purgedAt,
              fieldClocks: { deletedAt: purgeClock },
            },
            buildDeltaAad('tombstone', entityId),
          );
          const purgeDelta: SyncDelta = {
            id: deriveIdempotentDeltaId(
              'tombstone-purge',
              this.masterKey,
              JSON.stringify({ entityId, deviceId: this.deviceId, purgeClock }),
            ),
            entityType: 'tombstone',
            entityId,
            deviceId: this.deviceId,
            lamportTs: purgeClock.logical || 1,
            vectorClock: { [this.deviceId]: purgeClock.logical || 1 },
            ciphertext: sealed.ciphertext,
            nonce: sealed.nonce,
            createdAt: purgedAt,
          };
          deltasToPush.push(purgeDelta);
          generatedFullDeltas.push(purgeDelta);
        }

        if (generatedFullDeltas.length > 0) {
          const existingPendingIds = new Set(this.pendingDeltas.map((d) => d.id));
          for (const d of generatedFullDeltas) {
            if (!existingPendingIds.has(d.id)) {
              this.pendingDeltas.push(d);
              existingPendingIds.add(d.id);
            }
          }
          this.persist('pendingDeltas', this.pendingDeltas);
        }
      }

      // 1. Chunked Push with ID-based trimming, throttled persistence (crash-safe via finally + idempotent server dedup),
      // and safe cursor fast-forward.
      if (deltasToPush.length > 0) {
        const chunks = this.chunkDeltasForPush(deltasToPush);
        let pendingDirty = false;
        let lastPendingPersistAt = Date.now();
        try {
          for (const chunk of chunks) {
            const pushRes = await transport.push({
              deviceId: this.deviceId,
              clientCursor: this.syncCursor,
              deltas: chunk,
            });
            if (epoch !== this.accountEpoch) {
              pendingDirty = false;
              return {
                success: false,
                pulledCount,
                pushedCount,
                skipped: true,
                reason: 'already_syncing',
              };
            }

            if (!pushRes.success) {
              if (pushRes.statusCode === 400) {
                // Isolate schema-rejected / oversized deltas so they never head-of-line block the queue.
                const badIds = new Set<string>();
                let transientFailure = false;
                const candidates = chunk.length > 1 ? chunk.map((d) => [d]) : [chunk];
                for (const single of candidates) {
                  const retryRes =
                    chunk.length > 1
                      ? await transport.push({
                          deviceId: this.deviceId,
                          clientCursor: this.syncCursor,
                          deltas: single,
                        })
                      : pushRes;
                  if (retryRes.success) {
                    pushedCount += single.length;
                    const pushedIds = new Set(single.map((d) => d.id));
                    this.pendingDeltas = this.pendingDeltas.filter((d) => !pushedIds.has(d.id));
                    pendingDirty = true;
                    this.recordRecentPushedIds(pushedIds);
                    if (
                      typeof retryRes.startSeq === 'number' &&
                      typeof retryRes.endSeq === 'number' &&
                      retryRes.startSeq === this.syncCursor + 1
                    ) {
                      this.persistSyncCursor(retryRes.endSeq);
                    }
                  } else if (retryRes.statusCode === 400) {
                    for (const bad of single) {
                      badIds.add(bad.id);
                      console.warn('[LocalStoreEngine] Dead-lettered rejected sync delta:', bad.id, retryRes.error);
                    }
                  } else {
                    syncError = retryRes.error ?? 'Failed to push changes';
                    statusCode = retryRes.statusCode;
                    retryAfterMs = retryRes.retryAfterMs;
                    if (statusCode === 426) upgradeRequired = true;
                    transientFailure = true;
                    break;
                  }
                }
                if (badIds.size > 0) {
                  const existingDead = this.safeJsonParse<SyncDelta[]>('deadLetterDeltas', []);
                  const rejected = chunk.filter((d) => badIds.has(d.id));
                  const nextDead = [...existingDead, ...rejected].slice(-50);
                  this.persist('deadLetterDeltas', nextDead);
                  this.deadLetterCount = nextDead.length;
                  this.pendingDeltas = this.pendingDeltas.filter((d) => !badIds.has(d.id));
                  pendingDirty = true;
                  syncError = syncError ?? `Skipped ${badIds.size} invalid or oversized sync delta(s)`;
                  statusCode = statusCode ?? 400;
                }
                if (pendingDirty) {
                  this.persist('pendingDeltas', this.pendingDeltas);
                  pendingDirty = false;
                  lastPendingPersistAt = Date.now();
                }
                this.notify();
                if (transientFailure) break;
                continue;
              }
              syncError = pushRes.error ?? 'Failed to push changes';
              statusCode = pushRes.statusCode;
              retryAfterMs = pushRes.retryAfterMs;
              if (statusCode === 426) upgradeRequired = true;
              break;
            }

            pushedCount += chunk.length;
            const pushedIds = new Set(chunk.map((d) => d.id));
            this.pendingDeltas = this.pendingDeltas.filter((d) => !pushedIds.has(d.id));
            pendingDirty = true;
            this.recordRecentPushedIds(pushedIds);
            if (typeof pushRes.latestSeq === 'number' && Number.isFinite(pushRes.latestSeq)) {
              this.lastServerLatestSeq = pushRes.latestSeq;
            }

            if (
              typeof pushRes.startSeq === 'number' &&
              typeof pushRes.endSeq === 'number' &&
              pushRes.startSeq === this.syncCursor + 1
            ) {
              this.persistSyncCursor(pushRes.endSeq);
            }

            const now = Date.now();
            if (
              this.pendingDeltas.length === 0 ||
              now - lastPendingPersistAt >= PENDING_PERSIST_INTERVAL_MS
            ) {
              this.persist('pendingDeltas', this.pendingDeltas);
              pendingDirty = false;
              lastPendingPersistAt = now;
            }
            // Notify subscribers so the pending count badge ticks down live during large pushes.
            this.notify();
          }
        } finally {
          if (pendingDirty && epoch === this.accountEpoch) {
            this.persist('pendingDeltas', this.pendingDeltas);
          }
        }
      }

      // 2. Paginated Pull (loop while hasMore && deltas.length > 0)
      const shouldSkipPullForBackpressure =
        statusCode === 426 || statusCode === 429 || statusCode === 503;

      if (!shouldSkipPullForBackpressure) {
        // Capture initial empty-vault state once for the entire paginated pull so
        // multiple self-device vault_config deltas (same page or across pages) reconcile
        // to the newest HLC instead of stopping at the first one.
        const allowSelfVaultRestore =
          !this.vaultConfig.updatedAt && !this.vaultConfig.hlc;

        let didSnapshotReset = false;
        let didSelfHealCursorReset = false;
        const shouldBypassPullCache = Boolean(options?.bypassCache || forceFullPush || pushedCount > 0);
        for (let page = 0; page < SYNC_PULL_MAX_PAGES; page++) {
          const pullRes = await transport.pull({
            deviceId: this.deviceId,
            sinceCursor: this.syncCursor,
            limit: 500,
            ...(shouldBypassPullCache || didSelfHealCursorReset ? { bypassCache: true } : {}),
          });

          if (!pullRes.success) {
            syncError = syncError ?? pullRes.error ?? 'Failed to pull changes';
            statusCode = statusCode ?? pullRes.statusCode;
            retryAfterMs = retryAfterMs ?? pullRes.retryAfterMs;
            if (pullRes.statusCode === 426) upgradeRequired = true;
            break;
          }

          if (typeof pullRes.latestSeq === 'number' && Number.isFinite(pullRes.latestSeq)) {
            this.lastServerLatestSeq = pullRes.latestSeq;
            if (
              !pullRes.resetRequired &&
              !didSelfHealCursorReset &&
              this.syncCursor > pullRes.latestSeq
            ) {
              console.warn(
                `[LocalStoreEngine] Local syncCursor (${this.syncCursor}) exceeds server latestSeq (${pullRes.latestSeq}); resetting to 0 to re-pull.`,
              );
              this.resetSyncCursorForFullPull();
              didSelfHealCursorReset = true;
              continue;
            }
          }

          if (pullRes.resetRequired) {
            if (didSnapshotReset) {
              break;
            }
            if (!this.onSnapshotReset) {
              syncError = 'Sync history was compacted and no snapshot restore handler is configured.';
              break;
            }
            try {
              await this.onSnapshotReset({
                snapshotKey: pullRes.snapshotKey,
                snapshotSeq: pullRes.snapshotSeq,
              });
            } catch (err) {
              syncError = `Snapshot restore failed: ${(err as Error).message || String(err)}`;
              break;
            }
            if (epoch !== this.accountEpoch) {
              return {
                success: false,
                pulledCount,
                pushedCount,
                skipped: true,
                reason: 'already_syncing',
              };
            }
            didSnapshotReset = true;
            if (pullRes.snapshotSeq !== undefined) {
              this.persistSyncCursor(pullRes.snapshotSeq);
              // Continue pulling any tail deltas committed after snapshotSeq.
              continue;
            }
            break;
          }

          if (epoch !== this.accountEpoch) {
            return {
              success: false,
              pulledCount,
              pushedCount,
              skipped: true,
              reason: 'already_syncing',
            };
          }

          const remoteDeltas = pullRes.deltas.filter((d) => !this.recentPushedSet.has(d.id));
          if (remoteDeltas.length > 0) {
            const result = this.mutationLog.reconcileRemoteDeltas({
              deltas: remoteDeltas,
              localBookmarks: this.bookmarks,
              localCollections: this.collections,
              localTags: this.tags,
              localFeedSources: this.feedSources,
              localVaultConfigUpdatedAt: this.vaultConfig.updatedAt,
              localVaultConfigHlc: this.vaultConfig.hlc,
              allowSelfVaultRestore,
              localUserPrefsUpdatedAt: this.userPreferences.updatedAt,
              localUserPrefsHlc: this.userPreferences.hlc,
              masterKey: this.masterKey,
              vaultMasterKey: this.vaultSession.isUnlocked()
                ? this.vaultSession.getVaultMasterKey()!
                : null,
              deviceId: this.deviceId,
            });

            const prevBookmarkCount = this.bookmarks.length;
            this.bookmarks = result.updatedBookmarks;
            this.collections = result.updatedCollections;
            this.tags = result.updatedTags;
            this.feedSources = result.updatedFeedSources;
            for (const deletedId of result.deletedFeedSourceIds) {
              void this.feedItemStore.deleteFeed(deletedId).catch(() => {});
            }
            if (result.updatedVaultConfig) {
              this.applyRemoteVaultConfig(result.updatedVaultConfig);
            }
            if (result.updatedUserPreferences) {
              this.userPreferences = { ...result.updatedUserPreferences };
              this.persist('userPreferences', this.userPreferences);
            }
            if (result.deferredVaultDeltas.length > 0) {
              const seenIds = new Set(this.deferredVaultDeltas.map((d) => d.id));
              const nextDeferred = [...this.deferredVaultDeltas];
              for (const deferred of result.deferredVaultDeltas) {
                if (!seenIds.has(deferred.id)) {
                  nextDeferred.push(deferred);
                  seenIds.add(deferred.id);
                }
              }
              // Cap deferred queue size to prevent unbounded growth.
              this.deferredVaultDeltas = nextDeferred.slice(-500);
              this.persist('deferredVaultDeltas', this.deferredVaultDeltas);
            }
            pulledCount += result.pulledCount;

            if (result.changedBookmarkIds && result.changedBookmarkIds.length > 0) {
              this.persistBookmarks(result.changedBookmarkIds);
            } else if (
              !result.changedBookmarkIds ||
              this.bookmarks.length !== prevBookmarkCount
            ) {
              this.persistBookmarks();
            }
            this.persist('collections', this.collections);
            this.persist('tags', this.tags);
            this.persist('feedSources', this.feedSources);
            this.persistTombstones();
            this.persist('lastHlc', this.mutationLog.getHlc());
            if (pullRes.hasMore) {
              this.notify();
            }
          }

          const previousCursor = this.syncCursor;
          if (pullRes.nextCursor > this.syncCursor) {
            this.persistSyncCursor(pullRes.nextCursor);
          }

          if (
            !pullRes.hasMore ||
            pullRes.deltas.length === 0 ||
            pullRes.nextCursor <= previousCursor
          ) {
            if (!this.hasCompletedInitialPull) {
              this.hasCompletedInitialPull = true;
              this.persist('hasCompletedInitialPull', true);
            }
            break;
          }
        }

        // Replay any deferred non-vault bookmark_patch deltas whose base bookmark
        // arrived on a later pull page (even while the Private Vault is locked).
        if (this.deferredVaultDeltas.length > 0) {
          this.replayDeferredVaultDeltas(true);
        }
      }

      if (!syncError) {
        this.lastSyncedAt = new Date().toISOString();
        this.persist('lastSyncedAt', this.lastSyncedAt);
      }

      if (forceFullPush && !syncError && this.deadLetterCount > 0) {
        this.deadLetterCount = 0;
        this.storage.removeItem(`${this.prefix}deadLetterDeltas`);
      }

      this.isSyncing = false;
      this.notify();
      return {
        success: !syncError,
        pulledCount,
        pushedCount,
        ...(statusCode !== undefined ? { statusCode } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(upgradeRequired ? { upgradeRequired: true } : {}),
        ...(syncError ? { error: syncError } : {}),
      };
    } catch (err) {
      this.isSyncing = false;
      this.notify();
      return {
        success: false,
        pulledCount: 0,
        pushedCount: 0,
        error: (err as Error).message,
      };
    }
  }

  /**
   * Builds an E2EE snapshot envelope at the current syncCursor for R2 compaction.
   */
  public exportEncryptedSnapshot(): {
    ciphertext: string;
    nonce: string;
    sha256: string;
    byteLength: number;
    seq: number;
  } {
    const isVaultUnlocked = this.vaultSession.isUnlocked();
    const safeBookmarks = this.bookmarks.map((b) =>
      this.serializeBookmarkForStorage(b, isVaultUnlocked),
    );
    const payload = {
      version: 1,
      seq: this.syncCursor,
      bookmarks: safeBookmarks,
      collections: this.collections,
      tags: this.tags,
      feedSources: this.feedSources,
      tombstones: this.mutationLog.getTombstones(),
      tombstoneClocks: this.mutationLog.getTombstoneClocks(),
      purgedClocks: this.mutationLog.getPurgedClocks(),
      vaultConfig: this.vaultConfig,
    };
    const sealed = sealRecord(this.masterKey, payload);
    const envelopeBytes = new TextEncoder().encode(JSON.stringify(sealed));
    return {
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      sha256: uint8ArrayToHex(sha256(envelopeBytes)),
      byteLength: envelopeBytes.byteLength,
      seq: this.syncCursor,
    };
  }

  /**
   * Builds a gzip-compressed (when CompressionStream is available) E2EE snapshot
   * envelope at the current syncCursor for R2 compaction.
   */
  public async exportEncryptedSnapshotCompressed(): Promise<{
    ciphertext: string;
    nonce: string;
    sha256: string;
    byteLength: number;
    seq: number;
    compressed: boolean;
  }> {
    const isVaultUnlocked = this.vaultSession.isUnlocked();
    const safeBookmarks = this.bookmarks.map((b) =>
      this.serializeBookmarkForStorage(b, isVaultUnlocked),
    );
    const payload = {
      version: 1,
      seq: this.syncCursor,
      bookmarks: safeBookmarks,
      collections: this.collections,
      tags: this.tags,
      feedSources: this.feedSources,
      tombstones: this.mutationLog.getTombstones(),
      tombstoneClocks: this.mutationLog.getTombstoneClocks(),
      purgedClocks: this.mutationLog.getPurgedClocks(),
      vaultConfig: this.vaultConfig,
    };

    let sealed: { ciphertext: string; nonce: string };
    let compressed = false;
    if (typeof CompressionStream !== 'undefined' && typeof Response !== 'undefined') {
      try {
        const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
        const cs = new CompressionStream('gzip');
        const writer = cs.writable.getWriter();
        void writer.write(jsonBytes);
        void writer.close();
        const gzBuf = await new Response(cs.readable).arrayBuffer();
        const gzBytes = new Uint8Array(gzBuf);
        if (gzBytes.byteLength > 0 && gzBytes.byteLength < jsonBytes.byteLength) {
          sealed = sealRecord(this.masterKey, {
            v: 2,
            enc: 'gzip',
            data: uint8ArrayToBase64(gzBytes),
          });
          compressed = true;
        } else {
          sealed = sealRecord(this.masterKey, payload);
        }
      } catch {
        sealed = sealRecord(this.masterKey, payload);
      }
    } else {
      sealed = sealRecord(this.masterKey, payload);
    }

    const envelopeBytes = new TextEncoder().encode(JSON.stringify(sealed));
    return {
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      sha256: uint8ArrayToHex(sha256(envelopeBytes)),
      byteLength: envelopeBytes.byteLength,
      seq: this.syncCursor,
      compressed,
    };
  }

  /**
   * Restores base state from either a legacy v1 snapshot or a v2 gzip-compressed
   * encrypted snapshot, then re-applies any unpushed local pendingDeltas on top.
   */
  public async importEncryptedSnapshotAsync(
    ciphertext: string,
    nonce: string,
    snapshotSeq: number,
  ): Promise<{ success: boolean; error?: string }> {
    const unsealed = unsealRecord<Record<string, unknown>>(this.masterKey, ciphertext, nonce);
    if (!unsealed.data) {
      return { success: false, error: unsealed.error || 'Failed to decrypt snapshot' };
    }
    if (unsealed.data['v'] === 2 && unsealed.data['enc'] === 'gzip') {
      const b64 = unsealed.data['data'];
      if (typeof b64 !== 'string') {
        return { success: false, error: 'Invalid compressed snapshot payload' };
      }
      if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
        return { success: false, error: 'Browser does not support DecompressionStream gzip' };
      }
      try {
        const gzBytes = base64ToUint8Array(b64);
        const ds = new DecompressionStream('gzip');
        const writer = ds.writable.getWriter();
        void writer.write(new Uint8Array(gzBytes));
        void writer.close();
        const plainText = await new Response(ds.readable).text();
        const parsed = JSON.parse(plainText) as {
          version?: number;
          bookmarks?: Bookmark[];
          collections?: Collection[];
          tags?: Tag[];
          tombstones?: Record<string, string>;
          tombstoneClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
          purgedClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
          vaultConfig?: VaultConfig;
        };
        return this.applySnapshotPayload(parsed, snapshotSeq);
      } catch (err) {
        return {
          success: false,
          error: `Failed to decompress snapshot: ${(err as Error).message || String(err)}`,
        };
      }
    }
    return this.applySnapshotPayload(
      unsealed.data as {
        version?: number;
        bookmarks?: Bookmark[];
        collections?: Collection[];
        tags?: Tag[];
        tombstones?: Record<string, string>;
        tombstoneClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
        purgedClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
        vaultConfig?: VaultConfig;
      },
      snapshotSeq,
    );
  }

  /**
   * Restores base state from an encrypted snapshot after changelog compaction
   * and re-applies any unpushed local pendingDeltas on top.
   */
  public importEncryptedSnapshot(
    ciphertext: string,
    nonce: string,
    snapshotSeq: number,
  ): { success: boolean; error?: string } {
    const unsealed = unsealRecord<{
      version?: number;
      bookmarks?: Bookmark[];
      collections?: Collection[];
      tags?: Tag[];
      tombstones?: Record<string, string>;
      tombstoneClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
      purgedClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
      vaultConfig?: VaultConfig;
    }>(this.masterKey, ciphertext, nonce);

    if (!unsealed.data) {
      return { success: false, error: unsealed.error || 'Failed to decrypt snapshot' };
    }
    return this.applySnapshotPayload(unsealed.data, snapshotSeq);
  }

  private applySnapshotPayload(
    data: {
      version?: number;
      bookmarks?: Bookmark[];
      collections?: Collection[];
      tags?: Tag[];
      feedSources?: FeedSource[];
      tombstones?: Record<string, string>;
      tombstoneClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
      purgedClocks?: Record<string, import('@tessera/schemas').HlcTimestamp>;
      vaultConfig?: VaultConfig;
    },
    snapshotSeq: number,
  ): { success: boolean; error?: string } {
    let nextBookmarks = Array.isArray(data.bookmarks) ? data.bookmarks : [];
    let nextCollections = Array.isArray(data.collections) ? data.collections : [];
    let nextTags = Array.isArray(data.tags) ? data.tags : [];
    let nextFeedSources = Array.isArray(data.feedSources) ? data.feedSources : [];
    this.mutationLog.setTombstones(
      data.tombstones && typeof data.tombstones === 'object' ? data.tombstones : {},
    );
    this.mutationLog.setTombstoneClocks(
      data.tombstoneClocks && typeof data.tombstoneClocks === 'object'
        ? data.tombstoneClocks
        : {},
    );
    this.mutationLog.setPurgedClocks(
      data.purgedClocks && typeof data.purgedClocks === 'object' ? data.purgedClocks : {},
    );

    if (data.vaultConfig && typeof data.vaultConfig === 'object') {
      this.applyRemoteVaultConfig(data.vaultConfig);
    }

    // Re-apply unpushed local pendingDeltas using a synthetic remote deviceId so
    // reconcileRemoteDeltas merges them on top of the snapshot state.
    let nextDeferred = this.deferredVaultDeltas;
    if (this.pendingDeltas.length > 0) {
      const reapplied = this.mutationLog.reconcileRemoteDeltas({
        deltas: this.pendingDeltas,
        localBookmarks: nextBookmarks,
        localCollections: nextCollections,
        localTags: nextTags,
        localFeedSources: nextFeedSources,
        localVaultConfigUpdatedAt: this.vaultConfig.updatedAt,
        localVaultConfigHlc: this.vaultConfig.hlc,
        masterKey: this.masterKey,
        vaultMasterKey: this.vaultSession.isUnlocked()
          ? this.vaultSession.getVaultMasterKey()!
          : null,
        deviceId: `__snapshot_reapply__`,
      });
      nextBookmarks = reapplied.updatedBookmarks;
      nextCollections = reapplied.updatedCollections;
      nextTags = reapplied.updatedTags;
      nextFeedSources = reapplied.updatedFeedSources;
      if (reapplied.deferredVaultDeltas.length > 0) {
        const seenIds = new Set(nextDeferred.map((d) => d.id));
        nextDeferred = [...nextDeferred];
        for (const deferred of reapplied.deferredVaultDeltas) {
          if (!seenIds.has(deferred.id)) {
            nextDeferred.push(deferred);
            seenIds.add(deferred.id);
          }
        }
      }
    }

    this.sealedVaultEnvelopes.clear();
    this.bookmarks = nextBookmarks;
    this.collections = nextCollections;
    this.tags = nextTags;
    this.feedSources = nextFeedSources;
    this.deferredVaultDeltas = nextDeferred;
    this.persistBookmarks();
    this.persist('collections', this.collections);
    this.persist('tags', this.tags);
    this.persist('feedSources', this.feedSources);
    this.persist('deferredVaultDeltas', this.deferredVaultDeltas);
    this.persistTombstones();
    this.persistSyncCursor(snapshotSeq);
    this.lastCompactedSeq = Math.max(this.lastCompactedSeq, snapshotSeq);
    this.persist('lastCompactedSeq', this.lastCompactedSeq);
    this.notify();
    return { success: true };
  }

  /**
   * Uploads a compacted encrypted snapshot to R2 and checkpoints the server changelog
   * in the background once enough deltas have accumulated. Safe no-op if R2 is not configured.
   */
  public async compactSnapshotIfNeeded(options?: {
    minDeltaGap?: number;
    force?: boolean;
  }): Promise<{ compacted: boolean; seq?: number; byteLength?: number; skippedReason?: string; error?: string }> {
    const minDeltaGap = Math.max(1, options?.minDeltaGap ?? 2000);
    if (this.isCompacting) return { compacted: false, skippedReason: 'busy' };
    if (!options?.force && Date.now() < this.compactionCooldownUntil) {
      return { compacted: false, skippedReason: 'cooldown' };
    }
    if (!this.authToken) return { compacted: false, skippedReason: 'signed_out' };
    if (!this.hasCompletedInitialPull) return { compacted: false, skippedReason: 'initial_pull_pending' };
    if (this.pendingDeltas.length > 0) return { compacted: false, skippedReason: 'pending_deltas' };
    if (this.syncCursor <= 0) return { compacted: false, skippedReason: 'empty_cursor' };
    if (!options?.force && this.syncCursor - this.lastCompactedSeq < minDeltaGap) {
      return { compacted: false, skippedReason: 'below_threshold' };
    }

    const epoch = this.accountEpoch;
    this.isCompacting = true;
    try {
      const snap = await this.exportEncryptedSnapshotCompressed();
      if (epoch !== this.accountEpoch) {
        return { compacted: false, skippedReason: 'account_changed' };
      }

      const presign = await this.relayTransport.presignUpload({
        kind: 'snapshot',
        sha256: snap.sha256,
        byteLength: snap.byteLength,
        seq: snap.seq,
      });
      if (!presign.success || !presign.blobKey || !presign.uploadUrl) {
        this.compactionCooldownUntil =
          presign.statusCode === 503
            ? Date.now() + 60 * 60_000
            : Date.now() + 5 * 60_000;
        return {
          compacted: false,
          skippedReason: presign.statusCode === 503 ? 'storage_unavailable' : 'presign_failed',
          error: presign.error,
        };
      }

      const uploadBody = JSON.stringify({ ciphertext: snap.ciphertext, nonce: snap.nonce });
      const putRes = await globalThis.fetch(presign.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(presign.requiredHeaders ?? {}),
        },
        body: uploadBody,
        signal: AbortSignal.timeout(30_000),
      });
      if (!putRes.ok) {
        this.compactionCooldownUntil = Date.now() + 5 * 60_000;
        return { compacted: false, error: `Snapshot upload failed (${putRes.status})` };
      }

      if (epoch !== this.accountEpoch) {
        return { compacted: false, skippedReason: 'account_changed' };
      }

      const checkpointRes = await this.relayTransport.checkpoint({
        snapshotKey: presign.blobKey,
        snapshotSeq: snap.seq,
      });
      if (!checkpointRes.success) {
        this.compactionCooldownUntil = Date.now() + 5 * 60_000;
        return { compacted: false, error: checkpointRes.error || 'Checkpoint failed' };
      }

      this.lastCompactedSeq = snap.seq;
      this.persist('lastCompactedSeq', snap.seq);
      return { compacted: true, seq: snap.seq, byteLength: snap.byteLength };
    } catch (err) {
      this.compactionCooldownUntil = Date.now() + 5 * 60_000;
      return { compacted: false, error: (err as Error).message || 'Compaction failed' };
    } finally {
      this.isCompacting = false;
    }
  }

  /**
   * Downloads the compacted encrypted snapshot referenced by a resetRequired
   * pull response and restores local state from it.
   */
  public async restoreEncryptedSnapshot(
    snapshotKey: string,
    snapshotSeq: number,
  ): Promise<{ success: boolean; error?: string }> {
    if (!snapshotKey) {
      return { success: false, error: 'Missing snapshotKey for sync reset' };
    }
    const presigned = await this.relayTransport.presignDownload([snapshotKey]);
    if (!presigned.success || !presigned.urls?.[snapshotKey]) {
      return { success: false, error: presigned.error || 'Failed to presign snapshot download' };
    }
    const download = await this.relayTransport.downloadFromUrl(presigned.urls[snapshotKey]);
    if (!download.success || !download.body) {
      return { success: false, error: download.error || 'Failed to download snapshot' };
    }
    let envelope: { ciphertext?: unknown; nonce?: unknown };
    try {
      envelope = JSON.parse(download.body) as { ciphertext?: unknown; nonce?: unknown };
    } catch {
      return { success: false, error: 'Snapshot payload is not valid JSON' };
    }
    if (typeof envelope.ciphertext !== 'string' || typeof envelope.nonce !== 'string') {
      return { success: false, error: 'Snapshot payload is missing ciphertext or nonce' };
    }
    return this.importEncryptedSnapshotAsync(envelope.ciphertext, envelope.nonce, snapshotSeq);
  }

  // --- GitHub Gist Backup & Restore ---

  public getGistConfig(): GistConfig {
    return { ...this.gistConfig };
  }

  public setGistConfig(config: Partial<GistConfig>): void {
    this.gistConfig = { ...this.gistConfig, ...config };
    this.persist('gistConfig', this.gistConfig);
    this.notify();
  }

  public async backupToGist(): Promise<{
    success: boolean;
    gistId?: string;
    error?: string;
  }> {
    if (!this.gistConfig.token.trim()) {
      return { success: false, error: 'GitHub Personal Access Token is required' };
    }

    try {
      const isVaultUnlocked = this.vaultSession.isUnlocked();
      const payload: FullBackupPayload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        deviceId: this.deviceId,
        bookmarks: this.bookmarks.map((b) =>
          this.serializeBookmarkForStorage(b, isVaultUnlocked),
        ) as unknown as Bookmark[],
        collections: this.collections,
        tags: this.tags,
        tombstones: this.mutationLog.getTombstones(),
        vaultConfig: this.vaultConfig,
      };

      const result = await pushEncryptedGistBackup(
        this.gistConfig.token,
        this.gistConfig.gistId,
        payload,
        this.masterKey,
      );

      if (result.success) {
        this.setGistConfig({
          gistId: result.gistId || this.gistConfig.gistId,
          lastSyncAt: new Date().toISOString(),
          lastError: null,
        });
      } else {
        this.setGistConfig({ lastError: result.error || 'Backup failed' });
      }

      return result;
    } catch (err) {
      const errMsg = (err as Error).message;
      this.setGistConfig({ lastError: errMsg });
      return { success: false, error: errMsg };
    }
  }

  public async restoreFromGist(targetGistId?: string): Promise<{
    success: boolean;
    restoredCount?: number;
    error?: string;
  }> {
    const gistIdToUse = targetGistId || this.gistConfig.gistId;
    if (!this.gistConfig.token.trim() || !gistIdToUse) {
      return { success: false, error: 'GitHub Token and Gist ID are required' };
    }

    try {
      const result = await pullEncryptedGistBackup(
        this.gistConfig.token,
        gistIdToUse,
        this.masterKey,
      );

      if (!result.success || !result.payload) {
        return { success: false, error: result.error || 'Failed to pull Gist backup' };
      }

      const res = this.restoreFromPayload(result.payload);
      if (res.success) {
        this.setGistConfig({
          gistId: gistIdToUse,
          lastSyncAt: new Date().toISOString(),
          lastError: null,
        });
      }
      return res;
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  public triggerGistAutoBackup(): void {
    if (!this.gistConfig.autoSync || !this.gistConfig.token.trim()) return;

    if (this.gistDebounceTimer) {
      clearTimeout(this.gistDebounceTimer);
    }

    this.gistDebounceTimer = setTimeout(() => {
      this.backupToGist().catch((err) => {
        console.warn('[LocalStoreEngine] Gist auto-backup failed:', err);
      });
    }, 2500);
  }

  // --- Full Backup Payload Export & Restore ---

  public exportBackup(options: ExportBackupOptions = {}): FullBackupPayload {
    return this.exportFullBackupPayload(options);
  }

  public restoreBackup(payload: FullBackupPayload): {
    success: boolean;
    restoredCount: number;
    error?: string;
  } {
    return this.restoreFromPayload(payload);
  }

  public exportFullBackupPayload(options: ExportBackupOptions = {}): FullBackupPayload {
    const includeSecretsAndVault = options.includeSecretsAndVault ?? true;
    const includeVault = includeSecretsAndVault || Boolean(options.includeVault);
    const isVaultUnlocked = this.vaultSession.isUnlocked();
    const filteredBookmarks = includeVault
      ? this.bookmarks
      : this.bookmarks.filter((b) => !b.isVault);

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: this.deviceId,
      ...(includeSecretsAndVault ? { masterKey: this.masterKeyBase64 } : {}),
      bookmarks: filteredBookmarks.map((b) =>
        this.serializeBookmarkForStorage(b, isVaultUnlocked),
      ) as unknown as Bookmark[],
      collections: this.collections,
      tags: this.tags,
      ...(this.feedSources.length > 0 ? { feedSources: this.feedSources } : {}),
      tombstones: this.mutationLog.getTombstones(),
      ...(includeSecretsAndVault ? { vaultConfig: this.vaultConfig } : {}),
      ...(Object.keys(this.userPreferences).length > 0
        ? { userPreferences: this.userPreferences }
        : {}),
    };
  }

  public restoreFromPayload(payload: FullBackupPayload): {
    success: boolean;
    restoredCount: number;
    error?: string;
  } {
    try {
      if (!payload || typeof payload !== 'object') {
        throw new Error('Invalid backup payload format');
      }

      // Preserve the active cloud account's master key when signed in so restored items
      // stay readable across all devices logged into the same account.
      if (payload.masterKey && !this.authToken) {
        this.setMasterKey(payload.masterKey);
      }

      const incomingBookmarks = Array.isArray(payload.bookmarks) ? payload.bookmarks : [];
      const incomingCollections = Array.isArray(payload.collections) ? payload.collections : [];
      const incomingTags = Array.isArray(payload.tags) ? payload.tags : [];
      const incomingFeedSources = Array.isArray(payload.feedSources) ? payload.feedSources : [];
      const incomingTombstones =
        payload.tombstones && typeof payload.tombstones === 'object' ? payload.tombstones : {};

      // Merge feed sources and queue sync deltas
      const touchedFeedIds = new Set<string>();
      for (const fs of incomingFeedSources) {
        if (!fs?.id || !fs?.url) continue;
        const existingIdx = this.feedSources.findIndex((f) => f.id === fs.id);
        if (existingIdx >= 0) {
          this.feedSources[existingIdx] = fs;
        } else {
          this.feedSources.push(fs);
        }
        touchedFeedIds.add(fs.id);
      }

      // Merge collections and queue sync deltas
      const touchedCollectionIds = new Set<string>();
      for (const col of incomingCollections) {
        const existingIdx = this.collections.findIndex((c) => c.id === col.id);
        if (existingIdx >= 0) {
          this.collections[existingIdx] = col;
        } else {
          this.collections.push(col);
        }
        touchedCollectionIds.add(col.id);
      }

      // Merge tags and queue sync deltas
      const touchedTagIds = new Set<string>();
      for (const t of incomingTags) {
        const existingIdx = this.tags.findIndex((x) => x.name.toLowerCase() === t.name.toLowerCase());
        if (existingIdx >= 0) {
          this.tags[existingIdx] = t;
          touchedTagIds.add(t.id);
        } else {
          this.tags.push(t);
          touchedTagIds.add(t.id);
        }
      }

      // Merge tombstones, but allow explicit active bookmarks in this backup to resurrect
      // over stale local deletions (while still honoring deletions recorded inside the backup).
      const localTombstones = this.mutationLog.getTombstones();
      const mergedTombstones: Record<string, string> = { ...localTombstones, ...incomingTombstones };
      const touchedBookmarkIds = new Set<string>();
      const restoreNow = new Date().toISOString();

      for (const b of incomingBookmarks) {
        // Never import unsealed plaintext Vault bookmarks while the Vault is locked.
        if (
          b.isVault &&
          !this.vaultSession.isUnlocked() &&
          !(
            Boolean((b as unknown as { ciphertext?: unknown }).ciphertext) &&
            Boolean((b as unknown as { nonce?: unknown }).nonce)
          )
        ) {
          continue;
        }
        const backupTombstone = incomingTombstones[b.id];
        if (backupTombstone && (!b.updatedAt || b.updatedAt <= backupTombstone)) {
          continue;
        }
        const hadStaleLocalTombstone = !b.deletedAt && Boolean(mergedTombstones[b.id]);
        if (hadStaleLocalTombstone) {
          delete mergedTombstones[b.id];
        }
        const nextBookmark: Bookmark = hadStaleLocalTombstone
          ? { ...b, updatedAt: restoreNow, deletedAt: null }
          : b;

        const existingIdx = this.bookmarks.findIndex((x) => x.id === b.id);
        if (existingIdx >= 0) {
          const existingLocal = this.bookmarks[existingIdx]!;
          const incomingIsLockedPlaceholder =
            Boolean(nextBookmark.isVault) &&
            !nextBookmark.url &&
            nextBookmark.title === 'Locked Vault Item';
          const localHasRealVaultData =
            Boolean(existingLocal.isVault) && Boolean(existingLocal.url);
          if (incomingIsLockedPlaceholder && localHasRealVaultData) {
            continue;
          }
          this.bookmarks[existingIdx] = nextBookmark;
        } else {
          this.bookmarks.push(nextBookmark);
        }
        touchedBookmarkIds.add(b.id);
      }
      this.mutationLog.setTombstones(mergedTombstones);

      for (const col of this.collections) {
        if (!touchedCollectionIds.has(col.id)) continue;
        const delta = this.mutationLog.recordCollectionMutation({
          collection: col,
          masterKey: this.masterKey,
          deviceId: this.deviceId,
        });
        this.pendingDeltas.push(delta);
      }

      for (const tag of this.tags) {
        if (!touchedTagIds.has(tag.id)) continue;
        const delta = this.mutationLog.recordTagMutation({
          tag,
          masterKey: this.masterKey,
          deviceId: this.deviceId,
        });
        this.pendingDeltas.push(delta);
      }

      for (const feedSource of this.feedSources) {
        if (!touchedFeedIds.has(feedSource.id)) continue;
        const delta = this.mutationLog.recordFeedSourceMutation({
          feedSource,
          masterKey: this.masterKey,
          deviceId: this.deviceId,
        });
        this.pendingDeltas.push(delta);
      }

      this.bookmarks = this.bookmarks.map((b) => {
        if (!touchedBookmarkIds.has(b.id) || b.deletedAt || this.mutationLog.isDeleted(b.id)) {
          return b;
        }
        if (b.isVault && !this.vaultSession.isUnlocked()) {
          return b;
        }
        const key = b.isVault ? this.vaultSession.getVaultMasterKey()! : this.masterKey;
        const { delta, updatedBookmark } = this.mutationLog.recordBookmarkMutation({
          bookmark: b,
          key,
          deviceId: this.deviceId,
        });
        this.pendingDeltas.push(delta);
        return updatedBookmark;
      });

      // Restore vault configuration if present in payload, without clobbering an active vault
      // with an unconfigured backup snapshot.
      if (
        payload.vaultConfig &&
        typeof payload.vaultConfig === 'object' &&
        (payload.vaultConfig.isConfigured || !this.vaultConfig.isConfigured)
      ) {
        this.vaultConfig = {
          ...DEFAULT_VAULT_CONFIG,
          ...payload.vaultConfig,
        };
        if (this.vaultConfig.isConfigured) {
          this.queueVaultConfigSync();
        } else {
          this.persist('vaultConfig', this.vaultConfig);
        }
      }

      this.sealedVaultEnvelopes.clear();
      this.persistBookmarks();
      this.persist('collections', this.collections);
      this.persist('tags', this.tags);
      this.persist('feedSources', this.feedSources);
      this.persistTombstones();
      this.persist('pendingDeltas', this.pendingDeltas);

      this.notify();
      return { success: true, restoredCount: touchedBookmarkIds.size };
    } catch (err) {
      return { success: false, restoredCount: 0, error: (err as Error).message };
    }
  }

  public seedDemoData(payload: {
    bookmarks: Bookmark[];
    collections: Collection[];
    tags: Tag[];
  }): void {
    // Never seed demo items into an authenticated session or non-empty library.
    if (this.authToken || this.bookmarks.length > 0 || this.collections.length > 0) {
      return;
    }
    this.collections = [...payload.collections];
    this.tags = [...payload.tags];
    this.bookmarks = [...payload.bookmarks];
    this.persistBookmarks();
    this.persist('collections', this.collections);
    this.persist('tags', this.tags);
    this.notify();
  }

  public clearDemoData(): number {
    const isDemo = (id: string) =>
      id.startsWith('demo-bm-') || id.startsWith('demo-col-') || id.startsWith('demo-tag-');
    const prevCount = this.bookmarks.length;
    this.bookmarks = this.bookmarks.filter((b) => !isDemo(b.id));
    this.collections = this.collections.filter((c) => !isDemo(c.id));
    this.tags = this.tags.filter((t) => !isDemo(t.id));
    // Also drop any unsent deltas targeting demo IDs so they can never sync to a real account.
    this.pendingDeltas = this.pendingDeltas.filter((d) => !isDemo(d.entityId));
    this.persistBookmarks();
    this.persist('collections', this.collections);
    this.persist('tags', this.tags);
    this.persist('feedSources', this.feedSources);
    this.persist('pendingDeltas', this.pendingDeltas);
    this.notify();
    return prevCount - this.bookmarks.length;
  }

  public destroy(): void {
    this.clearAutoLockTimer();
    if (this.gistDebounceTimer) {
      clearTimeout(this.gistDebounceTimer);
      this.gistDebounceTimer = null;
    }
    this.sealedVaultEnvelopes.clear();
    this.lastPersistedJson.clear();
    this.subscribers.clear();
  }
}
