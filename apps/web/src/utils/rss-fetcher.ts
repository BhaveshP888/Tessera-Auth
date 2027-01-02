import type { CachedFeedItem, FeedFetchMeta, FeedSource } from '@tessera/schemas';
import {
  isPrivateOrLocalHost,
  parseFeedXml,
  pruneAllCachedFeedItems,
  pruneFeedItemsForSource,
} from '@tessera/core';
import { getEngine } from '../store/useLibraryStore.js';
import { useUIStore } from '../store/useUIStore.js';

export const FEED_REFRESH_COOLDOWN_MS = 15 * 60 * 1000;

export interface FeedRefreshResult {
  feedId: string;
  items: CachedFeedItem[];
  meta: FeedFetchMeta;
  notModified?: boolean;
  error?: string;
}

async function fetchXmlDirect(
  url: string,
  meta: FeedFetchMeta | null,
): Promise<{
  notModified: boolean;
  xml: string;
  finalUrl: string;
  etag?: string;
  lastModified?: string;
}> {
  const headers: Record<string, string> = {
    Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8',
  };
  if (meta?.etag) headers['If-None-Match'] = meta.etag;
  if (meta?.lastModified) headers['If-Modified-Since'] = meta.lastModified;

  const res = await fetch(url, {
    method: 'GET',
    headers,
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(8_000),
  });

  if (res.status === 304) {
    return {
      notModified: true,
      xml: '',
      finalUrl: res.url || url,
      etag: res.headers.get('etag') ?? meta?.etag,
      lastModified: res.headers.get('last-modified') ?? meta?.lastModified,
    };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const xml = await res.text();
  return {
    notModified: false,
    xml,
    finalUrl: res.url || url,
    etag: res.headers.get('etag') ?? undefined,
    lastModified: res.headers.get('last-modified') ?? undefined,
  };
}

async function fetchXmlViaProxy(
  url: string,
  meta: FeedFetchMeta | null,
): Promise<{
  notModified: boolean;
  xml: string;
  finalUrl: string;
  etag?: string;
  lastModified?: string;
}> {
  const engine = getEngine();
  const token = engine.getAuthToken();
  if (!token) {
    throw new Error('Sign in required to use the RSS Fetch Proxy.');
  }
  const serverUrl = engine.getSyncServerUrl().replace(/\/+$/, '');
  const res = await fetch(`${serverUrl}/api/rss/fetch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      url,
      ...(meta?.etag ? { etag: meta.etag } : {}),
      ...(meta?.lastModified ? { lastModified: meta.lastModified } : {}),
    }),
    signal: AbortSignal.timeout(12_000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    notModified?: boolean;
    xml?: string;
    finalUrl?: string;
    etag?: string;
    lastModified?: string;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `Proxy returned HTTP ${res.status}`);
  }
  return {
    notModified: Boolean(data.notModified),
    xml: data.xml || '',
    finalUrl: data.finalUrl || url,
    etag: data.etag,
    lastModified: data.lastModified,
  };
}

/**
 * Fetches, parses, prunes, and caches a single RSS/Atom feed strictly in local IndexedDB.
 * Tries direct browser fetch first; falls back to the opt-in `/api/rss/fetch` proxy
 * when enabled in Settings and signed in.
 */
export async function refreshSingleFeed(
  source: FeedSource,
  allSources: FeedSource[],
  options: { force?: boolean } = {},
): Promise<FeedRefreshResult> {
  const store = getEngine().getFeedItemStore();
  const existingMeta = await store.getMeta(source.id).catch(() => null);
  const existingItems = await store.getItemsByFeed(source.id).catch(() => []);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!source.enabled) {
    const pruned = pruneFeedItemsForSource(existingItems, source, nowMs);
    return {
      feedId: source.id,
      items: pruned,
      meta: existingMeta ?? { feedId: source.id },
    };
  }

  if (
    !options.force &&
    existingMeta?.lastFetchedAt &&
    nowMs - Date.parse(existingMeta.lastFetchedAt) < FEED_REFRESH_COOLDOWN_MS
  ) {
    const pruned = pruneFeedItemsForSource(existingItems, source, nowMs);
    if (pruned.length !== existingItems.length) {
      await store.replaceFeedItems(source.id, pruned).catch(() => {});
    }
    return {
      feedId: source.id,
      items: pruned,
      meta: existingMeta,
      notModified: true,
    };
  }

  if (isPrivateOrLocalHost(source.url)) {
    const meta: FeedFetchMeta = {
      feedId: source.id,
      lastFetchedAt: nowIso,
      lastError: 'Private/local feed hosts are blocked.',
    };
    await store.setMeta(meta).catch(() => {});
    return { feedId: source.id, items: existingItems, meta, error: meta.lastError };
  }

  const canUseProxy = useUIStore.getState().useRssProxy && Boolean(getEngine().getAuthToken());

  try {
    let fetched: Awaited<ReturnType<typeof fetchXmlDirect>>;
    try {
      fetched = await fetchXmlDirect(source.url, existingMeta);
    } catch (directErr) {
      if (!canUseProxy) throw directErr;
      fetched = await fetchXmlViaProxy(source.url, existingMeta);
    }

    if (fetched.notModified) {
      const pruned = pruneFeedItemsForSource(existingItems, source, nowMs);
      await store.replaceFeedItems(source.id, pruned).catch(() => {});
      const meta: FeedFetchMeta = {
        feedId: source.id,
        lastFetchedAt: nowIso,
        etag: fetched.etag ?? existingMeta?.etag,
        lastModified: fetched.lastModified ?? existingMeta?.lastModified,
      };
      await store.setMeta(meta).catch(() => {});
      return { feedId: source.id, items: pruned, meta, notModified: true };
    }

    const parsed = parseFeedXml(fetched.xml, source.id, {
      baseUrl: fetched.finalUrl,
      nowIso,
    });
    const merged = pruneFeedItemsForSource([...parsed.items, ...existingItems], source, nowMs);
    await store.replaceFeedItems(source.id, merged).catch(() => {});

    // Enforce global IndexedDB ceiling across all feeds.
    const allItems = await store.getAllItems().catch(() => merged);
    const globallyPruned = pruneAllCachedFeedItems(allItems, allSources, { nowMs });
    if (globallyPruned.length !== allItems.length) {
      await store.replaceAllItems(globallyPruned).catch(() => {});
    }

    const meta: FeedFetchMeta = {
      feedId: source.id,
      lastFetchedAt: nowIso,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
    };
    await store.setMeta(meta).catch(() => {});
    return { feedId: source.id, items: merged, meta };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Feed fetch failed';
    const friendly = canUseProxy
      ? rawMsg
      : `${rawMsg} (Enable RSS Fetch Proxy in Settings for CORS-blocked sites.)`;
    const pruned = pruneFeedItemsForSource(existingItems, source, nowMs);
    const meta: FeedFetchMeta = {
      feedId: source.id,
      lastFetchedAt: nowIso,
      etag: existingMeta?.etag,
      lastModified: existingMeta?.lastModified,
      lastError: friendly.slice(0, 500),
    };
    await store.setMeta(meta).catch(() => {});
    return { feedId: source.id, items: pruned, meta, error: meta.lastError };
  }
}

export async function loadCachedFeedItems(
  sources: FeedSource[],
): Promise<{ itemsByFeed: Record<string, CachedFeedItem[]>; metaByFeed: Record<string, FeedFetchMeta> }> {
  const store = getEngine().getFeedItemStore();
  const allItems = await store.getAllItems().catch(() => []);
  const pruned = pruneAllCachedFeedItems(allItems, sources);
  if (pruned.length !== allItems.length) {
    await store.replaceAllItems(pruned).catch(() => {});
  }

  const itemsByFeed: Record<string, CachedFeedItem[]> = {};
  const metaByFeed: Record<string, FeedFetchMeta> = {};
  for (const s of sources) {
    itemsByFeed[s.id] = [];
    const meta = await store.getMeta(s.id).catch(() => null);
    if (meta) metaByFeed[s.id] = meta;
  }
  for (const item of pruned) {
    const list = itemsByFeed[item.feedId];
    if (list) list.push(item);
  }
  return { itemsByFeed, metaByFeed };
}
