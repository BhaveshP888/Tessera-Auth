import type { BackfillPageMetadata } from './backfill.js';

export const METADATA_CACHE_STORAGE_KEY = 'tessera_meta_cache_v1';
export const METADATA_CACHE_MAX_ENTRIES = 300;
export const METADATA_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const METADATA_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export type CachedMetadataEntry =
  | {
      status: 'ok';
      metadata: BackfillPageMetadata;
      cachedAt: number;
      expiresAt: number;
    }
  | {
      status: 'miss';
      reason: string;
      cachedAt: number;
      expiresAt: number;
    };

export interface MetadataCacheOptions {
  maxEntries?: number;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  storageKey?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  now?: () => number;
}

function normalizeCacheKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return '';
  }
}

function resolveDefaultStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage context
  }
  return null;
}

function isValidCachedEntry(value: unknown): value is CachedMetadataEntry {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate['cachedAt'] !== 'number' || typeof candidate['expiresAt'] !== 'number') {
    return false;
  }
  if (candidate['status'] === 'miss') {
    return typeof candidate['reason'] === 'string';
  }
  if (candidate['status'] === 'ok') {
    const meta = candidate['metadata'];
    if (!meta || typeof meta !== 'object') return false;
    const m = meta as Record<string, unknown>;
    return (
      typeof m['url'] === 'string' &&
      typeof m['title'] === 'string' &&
      typeof m['description'] === 'string' &&
      typeof m['faviconUrl'] === 'string' &&
      typeof m['previewImageUrl'] === 'string'
    );
  }
  return false;
}

/**
 * Bounded LRU + TTL cache for locally fetched bookmark metadata.
 * Stores positive hits for 7 days and misses/failures for 24 hours so dead or
 * empty URLs are not re-fetched repeatedly. Vault URLs should never be written here.
 */
export class MetadataCache {
  private readonly maxEntries: number;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;
  private readonly storageKey: string;
  private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  private readonly now: () => number;
  private readonly entries = new Map<string, CachedMetadataEntry>();
  private hydrated = false;

  constructor(options: MetadataCacheOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? METADATA_CACHE_MAX_ENTRIES);
    this.positiveTtlMs = Math.max(1_000, options.positiveTtlMs ?? METADATA_CACHE_TTL_MS);
    this.negativeTtlMs = Math.max(1_000, options.negativeTtlMs ?? METADATA_NEGATIVE_TTL_MS);
    this.storageKey = options.storageKey ?? METADATA_CACHE_STORAGE_KEY;
    this.storage = options.storage === undefined ? resolveDefaultStorage() : options.storage;
    this.now = options.now ?? (() => Date.now());
  }

  private hydrate(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    if (!this.storage) return;

    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      const currentTime = this.now();
      for (const pair of parsed) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [key, entry] = pair as [unknown, unknown];
        if (typeof key !== 'string' || !isValidCachedEntry(entry)) continue;
        if (entry.expiresAt <= currentTime) continue;
        this.entries.set(key, entry);
      }
      this.evictOverflow();
    } catch {
      // Ignore corrupt cache data and start fresh.
      this.entries.clear();
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      const serialized = JSON.stringify(Array.from(this.entries.entries()));
      this.storage.setItem(this.storageKey, serialized);
    } catch {
      // Ignore quota or restricted storage failures.
    }
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  get(rawUrl: string): CachedMetadataEntry | null {
    this.hydrate();
    const key = normalizeCacheKey(rawUrl);
    if (!key) return null;

    const entry = this.entries.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      this.persist();
      return null;
    }

    // Refresh LRU position.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  setHit(rawUrl: string, metadata: BackfillPageMetadata): void {
    this.hydrate();
    const key = normalizeCacheKey(rawUrl);
    if (!key) return;

    const cachedAt = this.now();
    this.entries.delete(key);
    this.entries.set(key, {
      status: 'ok',
      metadata,
      cachedAt,
      expiresAt: cachedAt + this.positiveTtlMs,
    });
    this.evictOverflow();
    this.persist();
  }

  setMiss(rawUrl: string, reason: string): void {
    this.hydrate();
    const key = normalizeCacheKey(rawUrl);
    if (!key) return;

    const cachedAt = this.now();
    this.entries.delete(key);
    this.entries.set(key, {
      status: 'miss',
      reason,
      cachedAt,
      expiresAt: cachedAt + this.negativeTtlMs,
    });
    this.evictOverflow();
    this.persist();
  }

  clear(): void {
    this.hydrated = true;
    this.entries.clear();
    if (!this.storage) return;
    try {
      this.storage.removeItem(this.storageKey);
    } catch {
      // Ignore storage errors.
    }
  }

  get size(): number {
    this.hydrate();
    return this.entries.size;
  }
}

export const defaultMetadataCache = new MetadataCache();
