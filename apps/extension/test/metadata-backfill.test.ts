import { describe, expect, it } from 'bun:test';
import type { Bookmark } from '@tessera/schemas';

import {
  bookmarkNeedsMetadataBackfill,
  computeBackfillPatch,
  fetchHtmlMetadataLocally,
  runMetadataBackfill,
  type BackfillPageMetadata,
} from '../src/shared/metadata-backfill.js';

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  const now = new Date().toISOString();
  return {
    id: 'bm-1',
    url: 'https://example.com/article',
    title: 'Example Article',
    description: '',
    notes: '',
    tags: [],
    collectionId: null,
    isVault: false,
    isFavorite: false,
    isPinned: false,
    isArchived: false,
    faviconUrl: '',
    previewImageUrl: '',
    highlights: [],
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as Bookmark;
}

function makeMetadata(overrides: Partial<BackfillPageMetadata> = {}): BackfillPageMetadata {
  return {
    url: 'https://example.com/article',
    title: 'OG Article Title',
    description: 'Rich fetched description.',
    faviconUrl: 'https://example.com/assets/icon.svg',
    previewImageUrl: 'https://example.com/og-preview.png',
    ...overrides,
  };
}

describe('metadata-backfill', () => {
  it('detects eligible bookmarks and skips deleted, local/LAN, non-http, and complete records', () => {
    expect(bookmarkNeedsMetadataBackfill(makeBookmark())).toBe(true);
    expect(
      bookmarkNeedsMetadataBackfill(
        makeBookmark({
          description: 'Already set',
          previewImageUrl: '',
          faviconUrl: 'https://example.com/custom.png',
        }),
      ),
    ).toBe(true);
    expect(
      bookmarkNeedsMetadataBackfill(
        makeBookmark({
          description: 'Already set',
          previewImageUrl: 'https://example.com/og.png',
          faviconUrl: 'https://example.com/favicon.ico',
        }),
      ),
    ).toBe(true);

    // Already complete with explicit non-default favicon
    expect(
      bookmarkNeedsMetadataBackfill(
        makeBookmark({
          description: 'Complete',
          previewImageUrl: 'https://example.com/og.png',
          faviconUrl: 'https://example.com/assets/icon.svg',
        }),
      ),
    ).toBe(false);

    // Trashed, local/LAN, and non-http bookmarks are skipped
    expect(
      bookmarkNeedsMetadataBackfill(makeBookmark({ deletedAt: new Date().toISOString() })),
    ).toBe(false);
    expect(
      bookmarkNeedsMetadataBackfill(makeBookmark({ url: 'http://localhost:3000/dashboard' })),
    ).toBe(false);
    expect(
      bookmarkNeedsMetadataBackfill(makeBookmark({ url: 'http://192.168.1.25/router' })),
    ).toBe(false);
    expect(
      bookmarkNeedsMetadataBackfill(makeBookmark({ url: 'javascript:alert(1)' })),
    ).toBe(false);
  });

  it('computes minimal patches that only fill missing fields without overwriting existing data', () => {
    const bare = makeBookmark({
      title: 'https://example.com/article',
      description: '',
      faviconUrl: '',
      previewImageUrl: '',
    });
    expect(computeBackfillPatch(bare, makeMetadata())).toEqual({
      title: 'OG Article Title',
      description: 'Rich fetched description.',
      faviconUrl: 'https://example.com/assets/icon.svg',
      previewImageUrl: 'https://example.com/og-preview.png',
    });

    const partial = makeBookmark({
      title: 'My Custom Title',
      description: 'My existing description',
      faviconUrl: 'https://example.com/assets/my-icon.png',
      previewImageUrl: '',
    });
    expect(computeBackfillPatch(partial, makeMetadata())).toEqual({
      previewImageUrl: 'https://example.com/og-preview.png',
    });

    const complete = makeBookmark({
      title: 'My Custom Title',
      description: 'My existing description',
      faviconUrl: 'https://example.com/assets/my-icon.png',
      previewImageUrl: 'https://example.com/existing-preview.png',
    });
    expect(computeBackfillPatch(complete, makeMetadata())).toBeNull();
  });

  it('fetches HTML locally with credentials omitted and blocks non-HTML or LAN redirects', async () => {
    let seenCredentials: RequestCredentials | undefined;
    const okResult = await fetchHtmlMetadataLocally('https://example.com/post', {
      cache: null,
      fetchFn: (async (_url, init) => {
        seenCredentials = init?.credentials;
        return new Response('<html><title>Hi</title></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }) as typeof fetch,
      parseHtml: (_html, baseUrl) => makeMetadata({ url: baseUrl }),
    });
    expect(seenCredentials).toBe('omit');
    expect(okResult.status).toBe('ok');

    // Non-HTML response is skipped
    const pdfResult = await fetchHtmlMetadataLocally('https://example.com/report.pdf', {
      cache: null,
      fetchFn: (async () =>
        new Response('%PDF-1.7', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        })) as typeof fetch,
    });
    expect(pdfResult.status).toBe('skipped');

    // Redirect to private LAN address is skipped
    const lanRedirect = await fetchHtmlMetadataLocally('https://example.com/go', {
      cache: null,
      fetchFn: (async () => {
        const res = new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
        Object.defineProperty(res, 'url', { value: 'http://127.0.0.1:8080/internal' });
        return res;
      }) as typeof fetch,
    });
    expect(lanRedirect.status).toBe('skipped');

    // TypeError (browser CORS / network block) is tagged with isCorsOrNetwork
    const corsBlock = await fetchHtmlMetadataLocally('https://blocked.example/post', {
      cache: null,
      fetchFn: (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    });
    expect(corsBlock.status).toBe('failed');
    if (corsBlock.status === 'failed') {
      expect(corsBlock.isCorsOrNetwork).toBe(true);
    }
  });

  it('runs bounded batch backfill, survives failures, and stops cleanly on abort', async () => {
    const items = [
      makeBookmark({ id: 'b1', url: 'https://good.example/1' }),
      makeBookmark({ id: 'b2', url: 'https://fail.example/2' }),
      makeBookmark({ id: 'b3', url: 'https://same.example/3' }),
    ];
    const applied: Array<{ id: string; patch: unknown }> = [];

    const summary = await runMetadataBackfill(items, {
      concurrency: 2,
      cache: null,
      fetchFn: (async (input) => {
        const url = String(input);
        if (url.includes('fail.example')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }) as typeof fetch,
      parseHtml: (_html, baseUrl) => {
        if (baseUrl.includes('same.example')) {
          return makeMetadata({
            url: baseUrl,
            description: '',
            previewImageUrl: '',
            faviconUrl: '',
          });
        }
        return makeMetadata({ url: baseUrl });
      },
      applyPatch: async (bookmark, patch) => {
        applied.push({ id: bookmark.id, patch });
        return { success: true };
      },
    });

    expect(summary.total).toBe(3);
    expect(summary.processed).toBe(3);
    expect(summary.updated).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.isStopped).toBe(false);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.id).toBe('b1');

    // Immediate abort stops without applying patches
    const controller = new AbortController();
    controller.abort();
    const aborted = await runMetadataBackfill(items, {
      signal: controller.signal,
      applyPatch: async () => ({ success: true }),
    });
    expect(aborted.isStopped).toBe(true);
    expect(aborted.updated).toBe(0);
  });
});
