import {
  FEED_GLOBAL_MAX_CACHED_ITEMS,
  FEED_MAX_READ_KEYS,
  type CachedFeedItem,
  type FeedSource,
} from '@tessera/schemas';

const MS_PER_DAY = 86_400_000;

function getItemTimestampMs(item: CachedFeedItem): number {
  const pubMs = Date.parse(item.publishedAt);
  if (Number.isFinite(pubMs) && pubMs > 0) return pubMs;
  const fetchMs = Date.parse(item.fetchedAt);
  return Number.isFinite(fetchMs) && fetchMs > 0 ? fetchMs : 0;
}

/**
 * Applies per-feed age expiry (7/15/30d) and count cap (50/100/250) to a single feed's items.
 * Deduplicates by `entryKey`, preserving the newest metadata on collision.
 */
export function pruneFeedItemsForSource(
  items: CachedFeedItem[],
  source: Pick<FeedSource, 'retentionDays' | 'maxItems'>,
  nowMs: number = Date.now(),
): CachedFeedItem[] {
  const cutoffMs = nowMs - source.retentionDays * MS_PER_DAY;
  const byKey = new Map<string, { item: CachedFeedItem; ts: number }>();

  for (const item of items) {
    const ts = getItemTimestampMs(item);
    if (ts < cutoffMs) continue;
    const prev = byKey.get(item.entryKey);
    if (!prev || ts > prev.ts) {
      byKey.set(item.entryKey, { item, ts });
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.ts - a.ts)
    .slice(0, source.maxItems)
    .map((entry) => entry.item);
}

/**
 * Enforces per-feed retention across all feeds plus the global IndexedDB ceiling
 * (default 5,000 items total), evicting oldest items globally when exceeded.
 */
export function pruneAllCachedFeedItems(
  allItems: CachedFeedItem[],
  sources: FeedSource[],
  options: { nowMs?: number; globalMax?: number } = {},
): CachedFeedItem[] {
  const nowMs = options.nowMs ?? Date.now();
  const globalMax = options.globalMax ?? FEED_GLOBAL_MAX_CACHED_ITEMS;
  const sourceById = new Map(sources.map((s) => [s.id, s]));

  const grouped = new Map<string, CachedFeedItem[]>();
  for (const item of allItems) {
    if (!sourceById.has(item.feedId)) continue;
    const bucket = grouped.get(item.feedId);
    if (bucket) bucket.push(item);
    else grouped.set(item.feedId, [item]);
  }

  const kept: CachedFeedItem[] = [];
  for (const [feedId, items] of grouped) {
    const source = sourceById.get(feedId);
    if (!source) continue;
    kept.push(...pruneFeedItemsForSource(items, source, nowMs));
  }

  if (kept.length <= globalMax) return kept;

  return kept
    .map((item) => ({ item, ts: getItemTimestampMs(item) }))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, globalMax)
    .map((entry) => entry.item);
}

/**
 * Caps `readEntryKeys` to the newest `FEED_MAX_READ_KEYS` (250) entries so synced
 * `feed_source` deltas stay tiny forever.
 */
export function capReadEntryKeys(
  keys: string[],
  maxKeys: number = FEED_MAX_READ_KEYS,
): string[] {
  const uniqueReversed: string[] = [];
  const seen = new Set<string>();
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i]?.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueReversed.push(key);
    if (uniqueReversed.length >= maxKeys) break;
  }
  return uniqueReversed.reverse();
}
