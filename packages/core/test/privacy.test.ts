import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  getOriginFaviconUrl,
  isThirdPartyFaviconUrl,
  sanitizeFaviconUrl,
} from '../src/store/engine.js';

const LEGACY_GOOGLE_FAVICON = [
  'https:',
  '',
  'www.google.com',
  's2',
  'favicons?domain=example.org&sz=32',
].join('/');

describe('Privacy-safe bookmark enrichment', () => {
  it('returns the bookmark origin favicon and never a third-party favicon service', () => {
    expect(getOriginFaviconUrl('https://example.org/post?utm_source=x')).toBe(
      'https://example.org/favicon.ico',
    );
    // Loopback and private LAN origins return empty to avoid Local Network Access prompts.
    expect(getOriginFaviconUrl('http://localhost:3000/app')).toBe('');
    expect(getOriginFaviconUrl('http://192.168.1.1/status')).toBe('');
    expect(getOriginFaviconUrl('javascript:alert(1)')).toBe('');
    expect(getOriginFaviconUrl('not a url')).toBe('');
  });

  it('detects and replaces third-party favicon service URLs with the origin favicon', () => {
    expect(isThirdPartyFaviconUrl(LEGACY_GOOGLE_FAVICON)).toBe(true);
    expect(isThirdPartyFaviconUrl('https://example.org/favicon.ico')).toBe(false);

    expect(sanitizeFaviconUrl(LEGACY_GOOGLE_FAVICON, 'https://example.org/post')).toBe(
      'https://example.org/favicon.ico',
    );
    expect(sanitizeFaviconUrl('', 'https://example.org/post')).toBe('');
  });

  it('stores only first-party favicons when adding or updating bookmarks', () => {
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'privacy-test',
    });

    const created = engine.addBookmark({
      url: 'https://example.org/post',
      title: 'Post',
      faviconUrl: LEGACY_GOOGLE_FAVICON,
    });
    expect(created.faviconUrl).toBe('https://example.org/favicon.ico');

    const updated = engine.updateBookmark(created.id, {
      faviconUrl: LEGACY_GOOGLE_FAVICON,
    });
    expect(updated?.faviconUrl).toBe('https://example.org/favicon.ico');

    const defaulted = engine.addBookmark({
      url: 'https://example.net/page',
      title: 'Default',
    });
    expect(defaulted.faviconUrl).toBe('https://example.net/favicon.ico');
  });

  it('sanitizes legacy third-party favicon URLs when loading persisted bookmarks', () => {
    const storage = new MemoryStorageAdapter();
    storage.setItem(
      'tessera_v1_bookmarks',
      JSON.stringify([
        {
          id: 'legacy-1',
          url: 'https://example.org/post',
          title: 'Legacy',
          description: '',
          notes: '',
          faviconUrl: LEGACY_GOOGLE_FAVICON,
          previewImageUrl: '',
          tags: [],
          collectionId: null,
          isVault: false,
          isArchived: false,
          isFavorite: false,
          isPinned: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          deletedAt: null,
          versionClock: {},
        },
      ]),
    );

    const engine = new LocalStoreEngine({ storage, deviceId: 'legacy-load-test' });
    expect(engine.getBookmarks()[0]?.faviconUrl).toBe('https://example.org/favicon.ico');
  });
});

describe('Privacy and search claim guardrails', () => {
  const repoRoot = path.resolve(import.meta.dir, '../../..');
  const read = (relativePath: string) =>
    readFileSync(path.join(repoRoot, relativePath), 'utf8');

  it('keeps remote font, favicon-service, and metadata-proxy endpoints out of shipped code and docs', () => {
    const files = [
      'README.md',
      'bookmark-manager-architecture.html',
      'apps/extension/STORE_LISTING.md',
      'apps/extension/src/components/BookmarkForm.tsx',
      'apps/extension/src/components/BookmarkCard.tsx',
      'apps/extension/src/components/ReaderPanel.tsx',
      'apps/extension/src/components/VaultSecurityPanel.tsx',
      'apps/extension/src/components/DuplicateMergePanel.tsx',
      'apps/extension/src/components/VaultGate.tsx',
      'apps/extension/src/shared/passkey-unlock.ts',
      'apps/extension/src/shared/url-match.ts',
      'apps/web/src/components/AddBookmarkModal.tsx',
      'packages/core/src/store/engine.ts',
      'packages/core/src/archive/archive.ts',
      'packages/core/src/reader/content.ts',
      'server/src/app.ts',
    ];

    for (const file of files) {
      const content = read(file);
      expect(content).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
      expect(content).not.toMatch(/google\.com\/s2\/favicons/);
      expect(content).not.toMatch(/\/api\/proxy\/metadata/);
    }

    expect(existsSync(path.join(repoRoot, 'server/src/proxy/reader.ts'))).toBe(false);
  });

  it('does not advertise unwired SQLite FTS5 search in user-facing copy', () => {
    const userFacingFiles = [
      'README.md',
      'bookmark-manager-architecture.html',
      'apps/extension/STORE_LISTING.md',
      'apps/web/src/components/Header.tsx',
    ];

    for (const file of userFacingFiles) {
      const content = read(file);
      expect(content).not.toMatch(/\bFTS5\b/i);
      expect(content).not.toMatch(/full-text index/i);
    }
  });
});
