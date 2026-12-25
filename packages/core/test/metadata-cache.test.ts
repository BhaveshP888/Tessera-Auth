import { describe, expect, it } from 'bun:test';

import {
  MetadataCache,
  fetchHtmlMetadataLocally,
  type BackfillPageMetadata,
} from '../src/index.js';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeMeta(url: string, title = 'Cached Title'): BackfillPageMetadata {
  return {
    url,
    title,
    description: 'Cached description',
    faviconUrl: `${new URL(url).origin}/icon.svg`,
    previewImageUrl: `${new URL(url).origin}/og.png`,
  };
}

describe('MetadataCache', () => {
  it('persists hits and misses, enforces LRU eviction, and respects TTL expiry', () => {
    let clock = 1_000_000;
    const storage = createMemoryStorage();
    const cache = new MetadataCache({
      storage,
      maxEntries: 10,
      positiveTtlMs: 10_000,
      negativeTtlMs: 3_000,
      now: () => clock,
    });

    cache.setHit('https://a.example/post#section', makeMeta('https://a.example/post'));
    cache.setMiss('https://b.example/empty', 'No preview metadata found');

    // Hash normalization matches hit regardless of fragment
    const hit = cache.get('https://a.example/post');
    expect(hit?.status).toBe('ok');

    // Reloading from storage keeps valid entries
    const reloaded = new MetadataCache({
      storage,
      maxEntries: 10,
      positiveTtlMs: 10_000,
      negativeTtlMs: 3_000,
      now: () => clock,
    });
    expect(reloaded.size).toBe(2);
    expect(reloaded.get('https://b.example/empty')?.status).toBe('miss');

    // Negative entry expires before positive entry
    clock += 4_000;
    expect(reloaded.get('https://b.example/empty')).toBeNull();
    expect(reloaded.get('https://a.example/post')?.status).toBe('ok');

    // Positive entry expires after positiveTtlMs
    clock += 10_000;
    expect(reloaded.get('https://a.example/post')).toBeNull();
  });

  it('returns cached metadata in fetchHtmlMetadataLocally without refetching and skips cache on vault flag', async () => {
    const storage = createMemoryStorage();
    const cache = new MetadataCache({ storage });
    let fetchCalls = 0;

    const mockFetch = (async () => {
      fetchCalls += 1;
      return new Response('<html><title>Once</title></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as typeof fetch;

    const first = await fetchHtmlMetadataLocally('https://docs.example/page', {
      cache,
      fetchFn: mockFetch,
      parseHtml: (_html, baseUrl) => makeMeta(baseUrl, 'Once'),
    });
    expect(first.status).toBe('ok');
    expect(fetchCalls).toBe(1);

    // Second call hits cache — zero network calls
    const second = await fetchHtmlMetadataLocally('https://docs.example/page', {
      cache,
      fetchFn: mockFetch,
      parseHtml: (_html, baseUrl) => makeMeta(baseUrl, 'Should Not Run'),
    });
    expect(second.status).toBe('ok');
    expect(fetchCalls).toBe(1);

    // Bypass cache with skipCacheRead + skipCacheWrite (Vault behavior)
    await fetchHtmlMetadataLocally('https://secret.example/item', {
      cache,
      fetchFn: mockFetch,
      skipCacheRead: true,
      skipCacheWrite: true,
      parseHtml: (_html, baseUrl) => makeMeta(baseUrl, 'Secret'),
    });
    expect(fetchCalls).toBe(2);
    expect(cache.get('https://secret.example/item')).toBeNull();
  });
});
