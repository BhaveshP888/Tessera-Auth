import { describe, expect, it } from 'bun:test';
import type { Bookmark } from '@tessera/schemas';
import {
  deriveLocalPageMetadata,
  findDuplicateBookmark,
  normalizeComparableUrl,
  shouldApplyAutofillTitle,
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


describe('deriveLocalPageMetadata', () => {
  it('derives title and origin favicon locally without network or third-party services', () => {
    const result = deriveLocalPageMetadata('example.com/article');
    expect(result).toEqual({
      success: true,
      metadata: {
        url: 'https://example.com/article',
        title: 'Example',
        description: '',
        faviconUrl: 'https://example.com/favicon.ico',
        previewImageUrl: '',
      } satisfies PageMetadata,
    });
  });

  it('strips www from the fallback title and rejects unsafe schemes', () => {
    const result = deriveLocalPageMetadata('https://www.docs.example.org/guide');
    expect(result.success).toBe(true);
    expect(result.metadata?.title).toBe('Docs');
    expect(result.metadata?.faviconUrl).toBe('https://www.docs.example.org/favicon.ico');
    expect(result.metadata?.faviconUrl).not.toContain('google.com');

    const invalid = deriveLocalPageMetadata('javascript:alert(1)');
    expect(invalid.success).toBe(false);
    expect(invalid.error).toBe('Invalid target URL');
  });
});

describe('shouldApplyAutofillTitle', () => {
  const base = {
    currentTitle: '',
    initialTitle: '',
    lastAutofillTitle: null,
    urlChanged: true,
    titleEdited: false,
  };

  it('fills empty titles and generic browser placeholders', () => {
    expect(shouldApplyAutofillTitle(base)).toBe(true);
    expect(
      shouldApplyAutofillTitle({ ...base, currentTitle: 'New tab', initialTitle: 'New tab' }),
    ).toBe(true);
    expect(shouldApplyAutofillTitle({ ...base, currentTitle: 'Untitled' })).toBe(true);
  });

  it('replaces a stale title when the URL changed but preserves an untouched real page title', () => {
    expect(
      shouldApplyAutofillTitle({
        ...base,
        currentTitle: 'Old Page',
        initialTitle: 'Old Page',
        urlChanged: true,
      }),
    ).toBe(true);

    expect(
      shouldApplyAutofillTitle({
        ...base,
        currentTitle: 'Old Page',
        initialTitle: 'Old Page',
        urlChanged: false,
      }),
    ).toBe(false);
  });

  it('updates previously autofilled titles but never overwrites manually edited titles', () => {
    expect(
      shouldApplyAutofillTitle({
        ...base,
        currentTitle: 'Example',
        lastAutofillTitle: 'Example',
        urlChanged: false,
      }),
    ).toBe(true);

    expect(
      shouldApplyAutofillTitle({
        ...base,
        currentTitle: 'My custom title',
        initialTitle: 'New tab',
        titleEdited: true,
        urlChanged: true,
      }),
    ).toBe(false);
  });

  it('still fills a manually cleared title even after editing', () => {
    expect(
      shouldApplyAutofillTitle({
        ...base,
        currentTitle: '   ',
        titleEdited: true,
      }),
    ).toBe(true);
  });
});