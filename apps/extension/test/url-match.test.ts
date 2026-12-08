import { describe, expect, it } from 'bun:test';
import type { Bookmark } from '@tessera/schemas';
import {
  fetchPageMetadata,
  findDuplicateBookmark,
  normalizeComparableUrl,
  validateHttpUrl,
  validateServerUrl,
  type PageMetadata,
} from '../src/shared/url-match.js';

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  const now = '2026-12-08T00:00:00.000Z';
  return {
    id: 'bm-1',
    url: 'https://example.com/article',
    title: 'Example Article',
    description: '',
    notes: '',
    faviconUrl: '',
    previewImageUrl: '',
    tags: [],
    collectionId: null,
    isVault: false,
    isArchived: false,
    isFavorite: false,
    isPinned: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    versionClock: {},
    ...overrides,
  };
}

describe('validateHttpUrl', () => {
  it('accepts valid http/https URLs and normalizes bare domains to https://', () => {
    expect(validateHttpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(validateHttpUrl('http://example.com/path?q=1#sec')).toBe('http://example.com/path?q=1#sec');
    expect(validateHttpUrl('example.com')).toBe('https://example.com');
    expect(validateHttpUrl('  sub.example.com/docs  ')).toBe('https://sub.example.com/docs');
    expect(validateHttpUrl('localhost:8787')).toBe('https://localhost:8787');
  });

  it('rejects dangerous and non-http(s) schemes and malformed inputs', () => {
    expect(validateHttpUrl('javascript:alert(1)')).toBeNull();
    expect(validateHttpUrl('JAVASCRIPT:alert(1)')).toBeNull();
    expect(validateHttpUrl('java\tscript:alert(1)')).toBeNull();
    expect(validateHttpUrl('javascript:123')).toBeNull();
    expect(validateHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(validateHttpUrl('file:///etc/passwd')).toBeNull();
    expect(validateHttpUrl('vbscript:foo')).toBeNull();
    expect(validateHttpUrl('ftp://example.com/file')).toBeNull();
    expect(validateHttpUrl('about:blank')).toBeNull();
    expect(validateHttpUrl('')).toBeNull();
    expect(validateHttpUrl('   ')).toBeNull();
    expect(validateHttpUrl('/relative/path')).toBeNull();
    expect(validateHttpUrl('./relative')).toBeNull();
    expect(validateHttpUrl('not a url')).toBeNull();
    expect(validateHttpUrl('not-a-url')).toBeNull();
  });
});

describe('validateServerUrl', () => {
  it('accepts http/https server URLs and strips trailing slashes', () => {
    expect(validateServerUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(validateServerUrl('https://tesserabm.vercel.app')).toBe('https://tesserabm.vercel.app');
    expect(validateServerUrl('  https://tesserabm.vercel.app///  ')).toBe('https://tesserabm.vercel.app');
  });

  it('rejects javascript:, ftp:, empty strings, and bare non-scheme inputs', () => {
    expect(validateServerUrl('javascript:alert(1)')).toBeNull();
    expect(validateServerUrl('ftp://files.example.com')).toBeNull();
    expect(validateServerUrl('')).toBeNull();
    expect(validateServerUrl('   ')).toBeNull();
    expect(validateServerUrl('tesserabm.vercel.app')).toBeNull();
  });
});

describe('normalizeComparableUrl', () => {
  it('normalizes trailing slashes, lowercases hostnames, and strips tracking params', () => {
    expect(normalizeComparableUrl('HTTPS://Example.COM/Path/')).toBe('https://example.com/Path');
    expect(normalizeComparableUrl('https://example.com/')).toBe('https://example.com');
    expect(
      normalizeComparableUrl(
        'https://Example.COM/article/?utm_source=newsletter&utm_medium=email&utm_campaign=launch&utm_custom=1&fbclid=fb123&gclid=gc456&page=2&a=1',
      ),
    ).toBe('https://example.com/article?a=1&page=2');
  });

  it('returns empty string for invalid or unsafe URLs', () => {
    expect(normalizeComparableUrl('')).toBe('');
    expect(normalizeComparableUrl('javascript:alert(1)')).toBe('');
    expect(normalizeComparableUrl('file:///etc/passwd')).toBe('');
  });
});

describe('findDuplicateBookmark', () => {
  it('matches non-deleted Library bookmarks with equivalent normalized URLs', () => {
    const libraryBookmark = makeBookmark({
      id: 'lib-1',
      url: 'https://example.com/posts/hello/',
      isVault: false,
      deletedAt: null,
    });

    const match = findDuplicateBookmark(
      [libraryBookmark],
      'https://Example.COM/posts/hello?utm_source=x&fbclid=999',
      false,
    );

    expect(match).toEqual(libraryBookmark);
  });

  it('ignores soft-deleted bookmarks where deletedAt !== null', () => {
    const deletedBookmark = makeBookmark({
      id: 'lib-deleted',
      url: 'https://example.com/posts/hello',
      deletedAt: '2026-12-08T01:00:00.000Z',
    });

    expect(findDuplicateBookmark([deletedBookmark], 'https://example.com/posts/hello', true)).toBeNull();
  });

  it('matches unlocked Vault items when isVaultUnlocked is true', () => {
    const unlockedVaultBookmark = makeBookmark({
      id: 'vault-1',
      url: 'https://secret.example.com/item/',
      isVault: true,
      deletedAt: null,
    });

    const match = findDuplicateBookmark(
      [unlockedVaultBookmark],
      'https://SECRET.example.com/item?gclid=abc',
      true,
    );

    expect(match).toEqual(unlockedVaultBookmark);
  });

  it('never matches locked Vault items when isVaultUnlocked is false or url is empty', () => {
    const opaqueLockedVault = makeBookmark({
      id: 'vault-locked-empty',
      url: '',
      title: 'Locked Vault Item',
      isVault: true,
    });
    const stalePopulatedVault = makeBookmark({
      id: 'vault-locked-stale',
      url: 'https://secret.example.com/item',
      isVault: true,
    });

    expect(
      findDuplicateBookmark(
        [opaqueLockedVault, stalePopulatedVault],
        'https://secret.example.com/item',
        false,
      ),
    ).toBeNull();

    expect(findDuplicateBookmark([opaqueLockedVault], '', true)).toBeNull();
    expect(findDuplicateBookmark([opaqueLockedVault], 'javascript:alert(1)', true)).toBeNull();
  });
});

describe('fetchPageMetadata', () => {
  it('fetches and validates server metadata using AbortSignal.timeout and sanitizes image/favicon URLs', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedInit = init;
      return new Response(
        JSON.stringify({
          data: {
            url: 'https://example.com/article',
            title: 'Example Title',
            description: 'Example Description',
            faviconUrl: 'https://example.com/favicon.ico',
            previewImageUrl: 'javascript:alert(1)',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const result = await fetchPageMetadata('http://localhost:8787/', 'example.com/article', mockFetch);

    expect(capturedUrl).toBe('http://localhost:8787/api/proxy/metadata');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      success: true,
      metadata: {
        url: 'https://example.com/article',
        title: 'Example Title',
        description: 'Example Description',
        faviconUrl: 'https://example.com/favicon.ico',
        previewImageUrl: '',
      } satisfies PageMetadata,
    });
  });

  it('also supports { data: { url, title, description, favicon, image } } payload keys', async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            url: 'https://example.com/post',
            title: 'Post',
            description: 'Desc',
            favicon: 'https://example.com/icon.png',
            image: 'https://example.com/og.png',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const result = await fetchPageMetadata('https://tesserabm.vercel.app', 'https://example.com/post', mockFetch);
    expect(result).toEqual({
      success: true,
      metadata: {
        url: 'https://example.com/post',
        title: 'Post',
        description: 'Desc',
        faviconUrl: 'https://example.com/icon.png',
        previewImageUrl: 'https://example.com/og.png',
      },
    });
  });

  it('fails gracefully on invalid target/server schemes without calling fetch', async () => {
    let called = false;
    const mockFetch: typeof fetch = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const badTarget = await fetchPageMetadata('https://tesserabm.vercel.app', 'javascript:alert(1)', mockFetch);
    expect(badTarget.success).toBe(false);
    expect(badTarget.error).toBeTruthy();

    const badServer = await fetchPageMetadata('ftp://bad-server.example', 'https://example.com', mockFetch);
    expect(badServer.success).toBe(false);
    expect(badServer.error).toBeTruthy();

    expect(called).toBe(false);
  });

  it('fails gracefully on non-2xx responses, invalid Zod schema, unsafe returned URL scheme, and network errors', async () => {
    const non2xxFetch: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: 'Blocked SSRF URL' }), { status: 400 })) as typeof fetch;
    const non2xxRes = await fetchPageMetadata('https://tesserabm.vercel.app', 'https://example.com', non2xxFetch);
    expect(non2xxRes.success).toBe(false);
    expect(non2xxRes.error).toContain('Blocked SSRF URL');

    const badSchemaFetch: typeof fetch = (async () =>
      new Response(JSON.stringify({ data: { title: 123 } }), { status: 200 })) as typeof fetch;
    const badSchemaRes = await fetchPageMetadata(
      'https://tesserabm.vercel.app',
      'https://example.com',
      badSchemaFetch,
    );
    expect(badSchemaRes.success).toBe(false);
    expect(badSchemaRes.error).toBeTruthy();

    const unsafeUrlFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            url: 'javascript:alert(1)',
            title: 'Evil',
            description: '',
            favicon: '',
            image: '',
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    const unsafeUrlRes = await fetchPageMetadata(
      'https://tesserabm.vercel.app',
      'https://example.com',
      unsafeUrlFetch,
    );
    expect(unsafeUrlRes.success).toBe(false);
    expect(unsafeUrlRes.error).toBeTruthy();

    const networkErrorFetch: typeof fetch = (async () => {
      throw new Error('Request timed out');
    }) as typeof fetch;
    const networkErrRes = await fetchPageMetadata(
      'https://tesserabm.vercel.app',
      'https://example.com',
      networkErrorFetch,
    );
    expect(networkErrRes.success).toBe(false);
    expect(networkErrRes.error).toContain('Request timed out');

    const invalidJsonFetch: typeof fetch = (async () =>
      new Response('not-json', { status: 200 })) as typeof fetch;
    const invalidJsonRes = await fetchPageMetadata(
      'https://tesserabm.vercel.app',
      'https://example.com',
      invalidJsonFetch,
    );
    expect(invalidJsonRes.success).toBe(false);
    expect(invalidJsonRes.error).toBeTruthy();
  });

  it('uses caller-provided AbortSignal when specified', async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | null | undefined;
    const mockFetch: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      receivedSignal = init?.signal;
      return new Response(
        JSON.stringify({
          data: {
            url: 'https://example.com',
            title: 'Example',
            description: '',
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const result = await fetchPageMetadata('https://tesserabm.vercel.app', 'https://example.com', mockFetch, {
      signal: controller.signal,
    });
    expect(result.success).toBe(true);
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(false);
    controller.abort();
    expect(receivedSignal?.aborted).toBe(true);
  });
});
