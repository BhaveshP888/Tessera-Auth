import { describe, expect, it } from 'bun:test';
import type { Bookmark } from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  MutationLog,
  applyLinkHealthResult,
  captureReaderContent,
  checkLinkHealth,
  extractReaderContent,
  findDuplicateGroups,
  htmlToPlainText,
  mergeDuplicateBookmarkRecords,
  normalizeDuplicateUrl,
  searchBookmarksWithContent,
  searchPassages,
} from '../src/index.js';
import { reconcileBookmark } from '../src/sync/lww.js';

const NOW = new Date('2026-12-15T12:00:00.000Z');

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  return {
    id: 'bm-1',
    url: 'https://example.com/article',
    title: 'Example Article',
    description: '',
    notes: '',
    faviconUrl: 'https://example.com/favicon.ico',
    previewImageUrl: '',
    tags: [],
    collectionId: null,
    isVault: false,
    isArchived: false,
    isFavorite: false,
    isPinned: false,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    deletedAt: null,
    versionClock: {},
    ...overrides,
  };
}

const createEngine = () =>
  new LocalStoreEngine({ storage: new MemoryStorageAdapter(), deviceId: 'switch-node' });

describe('Reader extraction and page-content search', () => {
  it('extracts readable article content without scripts, styles, or navigation', () => {
    const html = `<!doctype html>
      <html><head>
        <title>Fallback Title</title>
        <meta property="og:title" content="Deep Work & Focus" />
        <meta name="description" content="A practical guide to focused reading." />
        <meta name="author" content="Ada Lovelace" />
        <meta property="og:site_name" content="Example Journal" />
      </head><body>
        <nav>Home About Subscribe</nav>
        <article>
          <h1>Deep Work</h1>
          <p>Reading long articles carefully helps &amp; improves retention.</p>
          <script>window.secret = "not article text";</script>
          <p>Use highlights to remember key passages.</p>
        </article>
        <footer>Copyright footer</footer>
      </body></html>`;

    const content = extractReaderContent(html, 'https://www.example.com/deep-work', { now: NOW });
    expect(content.title).toBe('Deep Work & Focus');
    expect(content.excerpt).toBe('A practical guide to focused reading.');
    expect(content.byline).toBe('Ada Lovelace');
    expect(content.siteName).toBe('Example Journal');
    expect(content.paragraphs).toContain('Deep Work');
    expect(content.paragraphs).toContain(
      'Reading long articles carefully helps & improves retention.',
    );
    expect(content.text).not.toContain('window.secret');
    expect(content.text).not.toContain('Home About Subscribe');
    expect(content.text).not.toContain('Copyright footer');
    expect(content.wordCount).toBeGreaterThan(5);
    expect(content.readingMinutes).toBeGreaterThanOrEqual(1);
    expect(content.capturedAt).toBe(NOW.toISOString());
  });

  it('decodes common entities and returns empty paragraphs for non-text markup', () => {
    expect(htmlToPlainText('<p>Tom &amp; Jerry &#x2014; &#169; 2026</p>')).toBe(
      'Tom & Jerry — © 2026',
    );
    const empty = extractReaderContent('<html><script>only()</script></html>', 'https://example.com');
    expect(empty.paragraphs).toEqual([]);
    expect(empty.text).toBe('');
    expect(empty.wordCount).toBe(0);
  });

  it('captures pages directly from the origin with no credentials and caps size', async () => {
    let observedUrl = '';
    let observedInit: RequestInit | undefined;
    const html = `<html><head><title>Local Page</title></head><body><article><p>${'word '.repeat(5000)}</p></article></body></html>`;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      observedUrl = String(input);
      observedInit = init;
      return new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }) as typeof fetch;

    const result = await captureReaderContent('https://example.org/page', {
      fetchFn: mockFetch,
      maxBytes: 20_000,
      now: NOW,
    });
    expect(result.success).toBe(true);
    expect(observedUrl).toBe('https://example.org/page');
    expect(observedInit?.credentials).toBe('omit');
    expect(observedInit?.referrerPolicy).toBe('no-referrer');
    expect(observedInit?.redirect).toBe('follow');
    expect(result.readerContent?.text.length).toBeLessThanOrEqual(200_000);
    expect(result.readerContent?.capturedAt).toBe(NOW.toISOString());

    const nonHtml = await captureReaderContent('https://example.org/plain', {
      fetchFn: (async () =>
        new Response('Plain text body', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        })) as typeof fetch,
      now: NOW,
    });
    expect(nonHtml.success).toBe(true);
    expect(nonHtml.readerContent?.text).toContain('Plain text body');
  });

  it('reports capture failures for bad URLs, HTTP errors, and unsupported content types', async () => {
    let calls = 0;
    const mockFetch = (async (input: RequestInfo | URL) => {
      calls++;
      if (String(input).includes('missing')) {
        return new Response('not found', { status: 404, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('binary', { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    }) as typeof fetch;

    const invalid = await captureReaderContent('javascript:alert(1)', { fetchFn: mockFetch });
    expect(invalid.success).toBe(false);
    expect(calls).toBe(0);

    const missing = await captureReaderContent('https://example.com/missing', { fetchFn: mockFetch });
    expect(missing.success).toBe(false);
    expect(missing.statusCode).toBe(404);
    expect(missing.error).toContain('404');

    const pdf = await captureReaderContent('https://example.com/file.pdf', { fetchFn: mockFetch });
    expect(pdf.success).toBe(false);
    expect(pdf.error).toContain('Unsupported content type');
  });

  it('searches local page content, highlights, and archive snapshots with snippets', () => {
    const readerBookmark = makeBookmark({
      id: 'reader-1',
      title: 'Notes on Databases',
      readerContent: {
        title: 'Notes on Databases',
        excerpt: 'Storage engines explained.',
        text: 'Write-ahead logging guarantees durability after a crash. Quantum storage is not covered.',
        paragraphs: [
          'Write-ahead logging guarantees durability after a crash.',
          'Quantum storage is not covered.',
        ],
        wordCount: 14,
        readingMinutes: 1,
        capturedAt: NOW.toISOString(),
      },
      highlights: [
        {
          id: 'h-1',
          text: 'durability after a crash',
          note: 'important guarantee',
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
        },
      ],
    });
    const archiveBookmark = makeBookmark({
      id: 'archive-1',
      title: 'Vanished Site',
      archiveSnapshot: {
        archivedAt: NOW.toISOString(),
        finalUrl: 'https://gone.example/page',
        title: 'Vanished Site',
        excerpt: '',
        text: 'The original article mentioned zephyr protocol details.',
        paragraphs: ['The original article mentioned zephyr protocol details.'],
        wordCount: 7,
        readingMinutes: 1,
      },
    });

    const readerResults = searchBookmarksWithContent([readerBookmark, archiveBookmark], 'quantum');
    expect(readerResults).toHaveLength(1);
    expect(readerResults[0]?.bookmark.id).toBe('reader-1');
    expect(readerResults[0]?.matchedIn).toContain('readerText');
    expect(readerResults[0]?.snippet).toContain('Quantum storage');

    const highlightResults = searchBookmarksWithContent(
      [readerBookmark, archiveBookmark],
      'guarantee',
    );
    expect(highlightResults.map((item) => item.bookmark.id)).toContain('reader-1');
    expect(highlightResults[0]?.matchedIn.some((field) => field === 'highlights' || field === 'readerText')).toBe(true);

    const archiveResults = searchBookmarksWithContent(
      [readerBookmark, archiveBookmark],
      'zephyr',
    );
    expect(archiveResults).toHaveLength(1);
    expect(archiveResults[0]?.bookmark.id).toBe('archive-1');
    expect(archiveResults[0]?.matchedIn).toContain('archiveText');

    // Fuzzy/trigram matching still works for titles.
    const fuzzy = searchBookmarksWithContent([readerBookmark], 'databse');
    expect(fuzzy.length).toBe(1);

    expect(searchBookmarksWithContent([readerBookmark], 'unrelated-term')).toEqual([]);
    expect(searchBookmarksWithContent([readerBookmark, archiveBookmark], '  ').length).toBe(2);
  });

  it('finds matching passages within saved reader paragraphs', () => {
    const paragraphs = ['First paragraph about tokens.', 'Second paragraph about encryption.', 'Third note.'];
    expect(searchPassages(paragraphs, 'encryption').map((m) => m.index)).toEqual([1]);
    expect(searchPassages(paragraphs, 'second encryption').map((m) => m.index)).toEqual([1]);
    expect(searchPassages(paragraphs, '').length).toBe(3);
    expect(searchPassages(paragraphs, 'missing')).toEqual([]);
  });
});

describe('Highlights and bookmark field sync', () => {
  it('adds, updates, deduplicates, and removes highlights with local mutations', () => {
    const engine = createEngine();
    const bookmark = engine.addBookmark({ url: 'https://example.com/read', title: 'Read' });

    const created = engine.addHighlight(bookmark.id, {
      text: 'important passage',
      note: 'why it matters',
      color: '#fde68a',
    });
    expect(created.success).toBe(true);
    expect(created.bookmark?.highlights).toHaveLength(1);
    const highlightId = created.bookmark!.highlights![0]!.id;

    const duplicate = engine.addHighlight(bookmark.id, { text: 'important passage' });
    expect(duplicate.bookmark?.highlights).toHaveLength(1);
    expect(engine.getPendingDeltasCount()).toBe(2); // add + one highlight mutation

    const updated = engine.updateHighlight(bookmark.id, highlightId, {
      note: 'updated note',
      color: '#ffffff',
    });
    expect(updated.success).toBe(true);
    expect(updated.bookmark?.highlights?.[0]?.note).toBe('updated note');
    expect(updated.bookmark?.highlights?.[0]?.color).toBe('#ffffff');

    const removed = engine.removeHighlight(bookmark.id, highlightId);
    expect(removed.success).toBe(true);
    expect(removed.bookmark?.highlights).toEqual([]);
    expect(engine.removeHighlight(bookmark.id, 'missing').success).toBe(false);
    expect(engine.addHighlight(bookmark.id, { text: '   ' }).success).toBe(false);
  });

  it('rejects highlight/reader/archive/link mutations for locked Vault items', async () => {
    const engine = createEngine();
    engine.setupVault('1234567');
    const vaultBookmark = engine.addBookmark({
      url: 'https://secret.example/read',
      title: 'Secret',
      isVault: true,
    });
    engine.lockVault();

    expect(engine.addHighlight(vaultBookmark.id, { text: 'nope' }).success).toBe(false);
    expect((await engine.captureBookmarkReader(vaultBookmark.id)).success).toBe(false);
    expect((await engine.archiveBookmark(vaultBookmark.id)).success).toBe(false);
    expect((await engine.checkBookmarkLink(vaultBookmark.id)).success).toBe(false);
    expect(
      engine.mergeDuplicateBookmarks(vaultBookmark.id, ['another']).success,
    ).toBe(false);
  });

  it('preserves new fields through sealed vault lock/unlock and sync reconciliation', async () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'sealed-node' });
    engine.setupVault('1234567');
    const vaultBookmark = engine.addBookmark({
      url: 'https://secret.example/read',
      title: 'Secret',
      isVault: true,
    });
    const highlighted = engine.addHighlight(vaultBookmark.id, { text: 'vault highlight' });
    expect(highlighted.success).toBe(true);
    const archived = engine.updateBookmark(vaultBookmark.id, {
      readerContent: {
        title: 'Secret',
        excerpt: '',
        text: 'sealed reader text',
        paragraphs: ['sealed reader text'],
        wordCount: 3,
        readingMinutes: 1,
        capturedAt: NOW.toISOString(),
      },
    });
    expect(archived).not.toBeNull();
    engine.lockVault();

    const raw = storage.getItem('tessera_v1_bookmarks') ?? '';
    expect(raw).not.toContain('sealed reader text');
    expect(raw).not.toContain('vault highlight');

    const reloaded = new LocalStoreEngine({ storage, deviceId: 'sealed-node-2' });
    expect(reloaded.unlockVault('1234567').success).toBe(true);
    const unlocked = reloaded.getBookmark(vaultBookmark.id);
    expect(unlocked?.readerContent?.text).toBe('sealed reader text');
    expect(unlocked?.highlights?.[0]?.text).toBe('vault highlight');

    // Sealed delta reconciliation preserves all new fields.
    const bookmark = makeBookmark({
      id: 'sync-1',
      readerContent: {
        title: 'Sync',
        excerpt: 'Excerpt',
        text: 'reader body',
        paragraphs: ['reader body'],
        wordCount: 2,
        readingMinutes: 1,
        capturedAt: NOW.toISOString(),
      },
      highlights: [
        {
          id: 'h-sync',
          text: 'reader body',
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
        },
      ],
      archiveSnapshot: {
        archivedAt: NOW.toISOString(),
        finalUrl: 'https://example.com/article',
        title: 'Sync',
        excerpt: '',
        text: 'archived body',
        paragraphs: ['archived body'],
        wordCount: 2,
        readingMinutes: 1,
      },
      linkHealth: {
        status: 'ok',
        statusCode: 200,
        checkedAt: NOW.toISOString(),
        consecutiveFailures: 0,
      },
    });
    const key = new Uint8Array(32).fill(7);
    const log = new MutationLog();
    const { delta } = log.recordBookmarkMutation({ bookmark, key, deviceId: 'remote' });
    const remote = new MutationLog();
    const reconciled = remote.reconcileRemoteDeltas({
      deltas: [delta],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      masterKey: key,
      vaultMasterKey: null,
      deviceId: 'local',
    });
    expect(reconciled.updatedBookmarks[0]?.readerContent?.text).toBe('reader body');
    expect(reconciled.updatedBookmarks[0]?.highlights?.[0]?.text).toBe('reader body');
    expect(reconciled.updatedBookmarks[0]?.archiveSnapshot?.text).toBe('archived body');
    expect(reconciled.updatedBookmarks[0]?.linkHealth?.status).toBe('ok');

    const newerLocal = reconcileBookmark(
      { ...bookmark, updatedAt: '2026-12-16T00:00:00.000Z', title: 'Local Newer' },
      { ...bookmark, updatedAt: '2026-12-15T00:00:00.000Z', title: 'Remote Older' },
      'local',
      'remote',
      1,
    );
    expect(newerLocal.title).toBe('Local Newer');
    expect(newerLocal.readerContent?.text).toBe('reader body');
  });
});

describe('Archive snapshots, link rot, and duplicate merge', () => {
  it('classifies link health locally and updates consecutive failures', async () => {
    const requestedMethods: string[] = [];
    let observedInit: RequestInit | undefined;
    const okFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestedMethods.push(init?.method ?? 'GET');
      observedInit = init;
      return new Response('', { status: 200 });
    }) as typeof fetch;
    const ok = await checkLinkHealth('https://example.com/page', { fetchFn: okFetch, now: NOW });
    expect(ok.linkHealth.status).toBe('ok');
    expect(ok.linkHealth.statusCode).toBe(200);
    expect(ok.linkHealth.checkedAt).toBe(NOW.toISOString());
    expect(requestedMethods).toEqual(['HEAD']);
    expect(observedInit?.credentials).toBe('omit');
    expect(observedInit?.referrerPolicy).toBe('no-referrer');

    const redirectFetch = (async () =>
      new Response('', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;
    // Response.url is empty in this mock, compare status path only.
    const redirect = await checkLinkHealth('https://example.com/old', {
      fetchFn: redirectFetch,
      now: NOW,
    });
    expect(redirect.linkHealth.status).toBe('ok');

    const brokenFetch = (async () => new Response('missing', { status: 404 })) as typeof fetch;
    const broken = await checkLinkHealth('https://example.com/gone', {
      fetchFn: brokenFetch,
      now: NOW,
    });
    expect(broken.linkHealth.status).toBe('broken');
    expect(broken.linkHealth.statusCode).toBe(404);

    const serverErrorFetch = (async () => new Response('err', { status: 503 })) as typeof fetch;
    const serverError = await checkLinkHealth('https://example.com/down', {
      fetchFn: serverErrorFetch,
      now: NOW,
    });
    expect(serverError.linkHealth.status).toBe('unreachable');

    const networkFailFetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const networkFail = await checkLinkHealth('https://example.com/offline', {
      fetchFn: networkFailFetch,
      now: NOW,
    });
    expect(networkFail.linkHealth.status).toBe('unreachable');
    expect(networkFail.linkHealth.error).toContain('network down');

    const methodCounts: string[] = [];
    const fallbackFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      methodCounts.push(init?.method ?? 'GET');
      if (init?.method === 'HEAD') return new Response('', { status: 405 });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const fallback = await checkLinkHealth('https://example.com/head-blocked', {
      fetchFn: fallbackFetch,
      now: NOW,
    });
    expect(fallback.linkHealth.status).toBe('ok');
    expect(methodCounts).toEqual(['HEAD', 'GET']);

    const firstFailure = applyLinkHealthResult(undefined, broken.linkHealth);
    expect(firstFailure.consecutiveFailures).toBe(1);
    const secondFailure = applyLinkHealthResult(firstFailure, broken.linkHealth);
    expect(secondFailure.consecutiveFailures).toBe(2);
    expect(applyLinkHealthResult(secondFailure, ok.linkHealth).consecutiveFailures).toBe(0);
  });

  it('captures archive snapshots, updates link health, and records failures', async () => {
    const engine = createEngine();
    const bookmark = engine.addBookmark({ url: 'https://example.com/archive-me', title: 'Archive Me' });
    let failNext = false;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response('', { status: failNext ? 404 : 200 });
      }
      if (failNext) {
        return new Response('gone', { status: 404, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response(
        '<html><head><title>Saved</title></head><body><article><p>Persist this paragraph forever.</p></article></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    }) as typeof fetch;

    const archived = await engine.archiveBookmark(bookmark.id, { fetchFn: mockFetch, now: NOW });
    expect(archived.success).toBe(true);
    expect(archived.bookmark?.archiveSnapshot?.text).toBe('');
    expect(archived.bookmark?.archiveSnapshot?.paragraphs.join('\n\n')).toContain('Persist this paragraph forever.');
    expect(archived.bookmark?.readerContent?.text).toContain('Persist this paragraph forever.');
    expect(archived.bookmark?.linkHealth?.status).toBe('ok');

    const checked = await engine.checkBookmarkLink(bookmark.id, { fetchFn: mockFetch, now: NOW });
    expect(checked.success).toBe(true);
    expect(checked.linkHealth?.status).toBe('ok');

    failNext = true;
    const failedArchive = await engine.archiveBookmark(bookmark.id, {
      fetchFn: mockFetch,
      now: NOW,
    });
    expect(failedArchive.success).toBe(false);
    expect(failedArchive.bookmark?.linkHealth?.status).toBe('broken');
    expect(failedArchive.bookmark?.linkHealth?.consecutiveFailures).toBe(1);
    expect(failedArchive.bookmark?.archiveSnapshot?.paragraphs.join('\n\n')).toContain('Persist this paragraph forever.');

    const failedCheck = await engine.checkBookmarkLink(bookmark.id, {
      fetchFn: mockFetch,
      now: NOW,
    });
    expect(failedCheck.linkHealth?.status).toBe('broken');
    expect(failedCheck.linkHealth?.consecutiveFailures).toBe(2);
  });

  it('normalizes URLs and groups only visible duplicate bookmarks', () => {
    expect(
      normalizeDuplicateUrl('https://Example.com/path/?utm_source=x&b=2&a=1#frag/'),
    ).toBe('https://example.com/path?a=1&b=2#frag/');
    expect(normalizeDuplicateUrl('javascript:alert(1)')).toBe('');

    const libraryA = makeBookmark({ id: 'a', url: 'https://example.com/post/' });
    const libraryB = makeBookmark({ id: 'b', url: 'https://example.com/post?utm_source=news&fbclid=1' });
    const unique = makeBookmark({ id: 'c', url: 'https://example.com/other' });
    const deleted = makeBookmark({
      id: 'd',
      url: 'https://example.com/post',
      deletedAt: NOW.toISOString(),
    });
    const lockedVault = makeBookmark({
      id: 'v',
      url: 'https://example.com/post',
      isVault: true,
      title: 'Locked Vault Item',
    });

    const groups = findDuplicateGroups([libraryA, libraryB, unique, deleted, lockedVault], {
      isVaultUnlocked: false,
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.bookmarks.map((item) => item.id).sort()).toEqual(['a', 'b']);

    // Unlocked vault items group only among themselves by matching URL.
    const unlockedVault = makeBookmark({
      id: 'v2',
      url: 'https://example.com/post',
      isVault: true,
    });
    const unlockedGroups = findDuplicateGroups([lockedVault, unlockedVault], {
      isVaultUnlocked: true,
    });
    expect(unlockedGroups).toHaveLength(1);

    // Vault and library records sharing a URL stay in separate groups.
    const mixedGroups = findDuplicateGroups(
      [
        makeBookmark({ id: 'lib-1', url: 'https://example.com/shared' }),
        makeBookmark({ id: 'lib-2', url: 'https://example.com/shared/' }),
        makeBookmark({ id: 'vault-1', url: 'https://example.com/shared', isVault: true }),
        makeBookmark({ id: 'vault-2', url: 'https://example.com/shared?utm_campaign=x', isVault: true }),
      ],
      { isVaultUnlocked: true },
    );
    expect(mixedGroups).toHaveLength(2);
    expect(mixedGroups.every((group) => new Set(group.bookmarks.map((item) => item.isVault)).size === 1)).toBe(true);
  });

  it('merges duplicate bookmark fields and soft-deletes the duplicates', () => {
    const engine = createEngine();
    const primary = engine.addBookmark({
      url: 'https://example.com/post',
      title: 'Primary',
      description: 'First description',
      notes: 'Primary note',
      tags: ['alpha'],
      isFavorite: false,
    });
    const duplicate = engine.addBookmark({
      url: 'https://example.com/post?utm_source=news',
      title: 'Duplicate',
      description: 'First description',
      notes: 'Second note',
      tags: ['beta', 'alpha'],
      isPinned: true,
    });
    engine.addHighlight(primary.id, { text: 'shared highlight' });
    engine.addHighlight(duplicate.id, { text: 'duplicate highlight' });
    engine.updateBookmark(duplicate.id, {
      readerContent: {
        title: 'Duplicate',
        excerpt: '',
        text: 'duplicate reader text',
        paragraphs: ['duplicate reader text'],
        wordCount: 3,
        readingMinutes: 1,
        capturedAt: NOW.toISOString(),
      },
      archiveSnapshot: {
        archivedAt: NOW.toISOString(),
        finalUrl: 'https://example.com/post',
        title: 'Duplicate',
        excerpt: '',
        text: 'archived duplicate text',
        paragraphs: ['archived duplicate text'],
        wordCount: 3,
        readingMinutes: 1,
      },
      linkHealth: {
        status: 'ok',
        statusCode: 200,
        checkedAt: NOW.toISOString(),
        consecutiveFailures: 0,
      },
    });

    const plan = mergeDuplicateBookmarkRecords(
      engine.getBookmark(primary.id)!,
      [engine.getBookmark(duplicate.id)!],
    );
    expect(plan.description).toBe('First description');
    expect(plan.notes).toBe('Primary note\n\nSecond note');
    expect(plan.tags).toEqual(['alpha', 'beta']);
    expect(plan.isFavorite).toBe(false);
    expect(plan.isPinned).toBe(true);
    expect(plan.readerContent?.text).toBe('duplicate reader text');
    expect(plan.archiveSnapshot?.text).toBe('archived duplicate text');
    expect(plan.highlights?.map((h) => h.text).sort()).toEqual([
      'duplicate highlight',
      'shared highlight',
    ]);

    const merged = engine.mergeDuplicateBookmarks(primary.id, [duplicate.id]);
    expect(merged.success).toBe(true);
    expect(merged.mergedIds).toEqual([duplicate.id]);
    expect(merged.bookmark?.notes).toBe('Primary note\n\nSecond note');
    expect(merged.bookmark?.tags).toEqual(['alpha', 'beta']);
    expect(merged.bookmark?.isPinned).toBe(true);
    expect(merged.bookmark?.highlights?.length).toBe(2);
    expect(engine.getBookmarks().map((item) => item.id)).toEqual([primary.id]);
    expect(engine.getTrashedBookmarks().map((item) => item.id)).toEqual([duplicate.id]);

    expect(engine.mergeDuplicateBookmarks(primary.id, [duplicate.id]).success).toBe(false);

    // Vault and library bookmarks cannot be merged across boundaries.
    engine.setupVault('1234567');
    const vaultBookmark = engine.addBookmark({
      url: 'https://example.com/post',
      title: 'Vault',
      isVault: true,
    });
    expect(engine.mergeDuplicateBookmarks(primary.id, [vaultBookmark.id]).success).toBe(false);
  });

  it('keeps legacy bookmarks valid without new optional fields', () => {
    const engine = createEngine();
    const added = engine.addBookmark({ url: 'https://legacy.example', title: 'Legacy' });
    expect(added.readerContent).toBeUndefined();
    expect(added.highlights).toBeUndefined();
    expect(added.archiveSnapshot).toBeUndefined();
    expect(added.linkHealth).toBeUndefined();
  });
});
