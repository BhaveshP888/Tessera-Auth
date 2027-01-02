import type { IStorageAdapter } from '@tessera/core';

const FALLBACK_SERVER_URL = 'https://tessera-auth.onrender.com';
const envServerUrl = (import.meta as { env?: Record<string, string | undefined> }).env?.[
  'VITE_API_URL'
];
export const DEFAULT_SERVER_URL =
  envServerUrl && envServerUrl.trim()
    ? envServerUrl.trim().replace(/\/+$/, '')
    : FALLBACK_SERVER_URL;
export const EXTENSION_SERVER_URL_KEY = 'tessera_ext_server_url';
const DEFAULT_STORAGE_PREFIX = 'tessera_v1_';

export interface ExtensionSettings {
  serverUrl: string;
}

export interface ChromeStorageAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function resolveStorageArea(area?: ChromeStorageAreaLike): ChromeStorageAreaLike {
  if (area) {
    return area;
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return chrome.storage.local;
  }
  throw new Error('chrome.storage.local is not available in this environment.');
}

function coerceStorageValue(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string') {
    return value;
  }
  return JSON.stringify(value);
}

function normalizeHttpServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Synchronous in-memory cache pre-hydrated from `chrome.storage.local`
 * so `@tessera/core`'s `LocalStoreEngine` can run in MV3 Service Workers
 * and extension views without `window.localStorage`.
 */
export class ExtensionStorageAdapter implements IStorageAdapter {
  private cache = new Map<string, string>();
  private writeChain: Promise<void> = Promise.resolve();
  private readonly pendingWrites = new Set<Promise<void>>();

  private constructor(
    private readonly prefix: string,
    private readonly area: ChromeStorageAreaLike,
  ) {}

  static async create(
    prefix: string = DEFAULT_STORAGE_PREFIX,
    area?: ChromeStorageAreaLike,
  ): Promise<ExtensionStorageAdapter> {
    const adapter = new ExtensionStorageAdapter(prefix, resolveStorageArea(area));
    await adapter.reloadFromStorage();
    return adapter;
  }

  private pendingOps = new Map<string, { type: 'set'; value: string } | { type: 'remove' }>();
  private batchScheduled = false;

  private scheduleBatchFlush(): void {
    if (this.batchScheduled) return;
    this.batchScheduled = true;
    queueMicrotask(() => {
      this.batchScheduled = false;
      this.flushPendingOps();
    });
  }

  private flushPendingOps(): void {
    if (this.pendingOps.size === 0) return;
    const toSet: Record<string, string> = {};
    const toRemove: string[] = [];
    for (const [key, op] of this.pendingOps) {
      if (op.type === 'set') toSet[key] = op.value;
      else toRemove.push(key);
    }
    this.pendingOps.clear();
    if (Object.keys(toSet).length > 0) {
      void this.enqueue(() => this.area.set(toSet));
    }
    if (toRemove.length > 0) {
      void this.enqueue(() => this.area.remove(toRemove));
    }
  }

  getItem(key: string): string | null {
    return this.cache.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    const coerced = typeof value === 'string' ? value : String(value);
    this.cache.set(key, coerced);
    this.pendingOps.set(key, { type: 'set', value: coerced });
    this.scheduleBatchFlush();
  }

  removeItem(key: string): void {
    this.cache.delete(key);
    this.pendingOps.set(key, { type: 'remove' });
    this.scheduleBatchFlush();
  }

  clear(): void {
    const cachedKeys = Array.from(this.cache.keys());
    const pendingKeys = Array.from(this.pendingOps.keys());
    this.cache.clear();
    this.pendingOps.clear();
    void this.enqueue(() => this.removePrefixedFromArea([...cachedKeys, ...pendingKeys]));
  }

  async clearPrefix(): Promise<void> {
    for (const key of Array.from(this.cache.keys())) {
      if (key.startsWith(this.prefix)) {
        this.cache.delete(key);
      }
    }
    for (const key of Array.from(this.pendingOps.keys())) {
      if (key.startsWith(this.prefix)) {
        this.pendingOps.delete(key);
      }
    }
    await this.enqueue(() => this.removePrefixedFromArea());
  }

  async flush(): Promise<void> {
    this.flushPendingOps();
    while (this.pendingWrites.size > 0) {
      await Promise.all(Array.from(this.pendingWrites));
    }
  }

  async reloadFromStorage(): Promise<void> {
    await this.flush();
    const rawItems = await this.area.get(null);
    const nextCache = new Map<string, string>();
    for (const [key, value] of Object.entries(rawItems)) {
      if (!key.startsWith(this.prefix)) {
        continue;
      }
      const coerced = coerceStorageValue(value);
      if (coerced !== null) {
        nextCache.set(key, coerced);
      }
    }
    this.cache = nextCache;
  }

  private async removePrefixedFromArea(extraKeys: readonly string[] = []): Promise<void> {
    const rawItems = await this.area.get(null);
    const prefixedKeys = Object.keys(rawItems).filter((key) => key.startsWith(this.prefix));
    const keysToRemove = Array.from(new Set([...prefixedKeys, ...extraKeys]));
    if (keysToRemove.length > 0) {
      await this.area.remove(keysToRemove);
    }
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.writeChain.catch(() => undefined).then(operation);
    this.writeChain = run;
    this.pendingWrites.add(run);
    const cleanup = (): void => {
      this.pendingWrites.delete(run);
    };
    run.then(cleanup, cleanup);
    return run;
  }
}

export async function getExtensionSettings(
  area?: ChromeStorageAreaLike,
): Promise<ExtensionSettings> {
  const targetArea = resolveStorageArea(area);
  const stored = await targetArea.get(EXTENSION_SERVER_URL_KEY);
  const normalized = normalizeHttpServerUrl(stored[EXTENSION_SERVER_URL_KEY]);
  return {
    serverUrl: normalized ?? DEFAULT_SERVER_URL,
  };
}

export async function setExtensionSettings(
  partial: Partial<ExtensionSettings>,
  area?: ChromeStorageAreaLike,
): Promise<ExtensionSettings> {
  const targetArea = resolveStorageArea(area);
  if (partial.serverUrl === undefined) {
    return getExtensionSettings(targetArea);
  }
  const normalized = normalizeHttpServerUrl(partial.serverUrl);
  if (!normalized) {
    throw new Error('Invalid server URL: only http:// and https:// URLs are supported.');
  }
  await targetArea.set({ [EXTENSION_SERVER_URL_KEY]: normalized });
  return { serverUrl: normalized };
}
