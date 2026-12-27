import { describe, expect, it } from 'bun:test';
import {
  detectBookmarkFormat,
  exportToNetscapeHtml,
  manifest,
  parseBookmarkFile,
  parseChromeBookmarksHtml,
  parseNetscapeBookmarksHtml,
  parsePocketCsv,
  parsePocketHtml,
  parseRaindropCsv,
} from '../src/index.js';
import type { Bookmark, Collection } from '@tessera/schemas';

describe('Browser HTML Bookmarks Extension (@tessera/extension-html-import)', () => {
  it('defines valid extension manifest', () => {
    expect(manifest.id).toBe('html-import');
    expect(manifest.name).toBe('Browser HTML Bookmarks');
    expect(manifest.permissions).toContain('bookmarks.write');
    expect(manifest.permissions).toContain('tags.write');
  });

  it('parses standard Netscape Bookmarks HTML with folders, tags, and descriptions', () => {
    const sampleHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1610000000" LAST_MODIFIED="1610000000">Development</H3>
    <DL><p>
        <DT><A HREF="https://bun.sh" ADD_DATE="1610000000" ICON="https://bun.sh/favicon.ico" TAGS="javascript,runtime">Bun JavaScript</A>
        <DD>Fast all-in-one JavaScript runtime
        <DT><A HREF="https://github.com/torvalds/linux" ADD_DATE="1610000000" TAGS="kernel,c">Linux Kernel</A>
    </DL><p>
    <DT><A HREF="https://wikipedia.org" ADD_DATE="1610000000">Wikipedia</A>
</DL><p>`;

    const parsed = parseNetscapeBookmarksHtml(sampleHtml);
    expect(parsed.length).toBe(3);

    // Item 1
    expect(parsed[0]!.url).toBe('https://bun.sh');
    expect(parsed[0]!.title).toBe('Bun JavaScript');
    expect(parsed[0]!.collectionName).toBe('Development');
    expect(parsed[0]!.tags).toEqual(['javascript', 'runtime']);
    expect(parsed[0]!.description).toBe('Fast all-in-one JavaScript runtime');
    expect(parsed[0]!.faviconUrl).toBe('https://bun.sh/favicon.ico');

    // Item 2
    expect(parsed[1]!.url).toBe('https://github.com/torvalds/linux');
    expect(parsed[1]!.title).toBe('Linux Kernel');
    expect(parsed[1]!.collectionName).toBe('Development');
    expect(parsed[1]!.tags).toEqual(['kernel', 'c']);

    // Item 3 (Root)
    expect(parsed[2]!.url).toBe('https://wikipedia.org');
    expect(parsed[2]!.title).toBe('Wikipedia');
    expect(parsed[2]!.collectionName).toBeUndefined();
  });

  it('exports bookmarks and collections cleanly into standard Netscape HTML format', () => {
    const col: Collection = {
      id: 'c-dev',
      name: 'Development',
      color: '#38bdf8',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const bookmarks: Bookmark[] = [
      {
        id: 'b-1',
        url: 'https://bun.sh',
        title: 'Bun Runtime',
        description: 'Fast runtime',
        notes: '',
        faviconUrl: 'https://bun.sh/favicon.ico',
        previewImageUrl: '',
        tags: ['javascript', 'runtime'],
        collectionId: 'c-dev',
        isVault: false,
        isArchived: false,
        isFavorite: true,
        isPinned: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        versionClock: {},
      },
      {
        id: 'b-2',
        url: 'https://eff.org',
        title: 'EFF',
        description: '',
        notes: '',
        faviconUrl: '',
        previewImageUrl: '',
        tags: ['privacy'],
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
    ];

    const html = exportToNetscapeHtml(bookmarks, [col]);
    expect(html.includes('<!DOCTYPE NETSCAPE-Bookmark-file-1>')).toBe(true);
    expect(html.includes('<H3 ADD_DATE=')).toBe(true);
    expect(html.includes('Development</H3>')).toBe(true);
    expect(html.includes('HREF="https://bun.sh"')).toBe(true);
    expect(html.includes('TAGS="javascript,runtime"')).toBe(true);
    expect(html.includes('HREF="https://eff.org"')).toBe(true);

    // Re-import exported HTML to verify roundtrip fidelity
    const reimported = parseNetscapeBookmarksHtml(html);
    expect(reimported.length).toBe(2);
    expect(reimported[0]!.url).toBe('https://bun.sh');
    expect(reimported[0]!.collectionName).toBe('Development');
    expect(reimported[1]!.url).toBe('https://eff.org');
  });

  it('preserves full nested folder paths when parsing Netscape HTML', () => {
    const nestedHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Bookmarks Bar</H3>
  <DL><p>
    <DT><H3>Development</H3>
    <DL><p>
      <DT><H3>Runtime</H3>
      <DL><p>
        <DT><A HREF="https://bun.sh" ADD_DATE="1700000000">Bun</A>
      </DL><p>
      <DT><A HREF="https://github.com" ADD_DATE="1700000001">GitHub</A>
    </DL><p>
    <DT><A HREF="https://news.ycombinator.com">HN</A>
  </DL><p>
</DL><p>`;

    const parsed = parseNetscapeBookmarksHtml(nestedHtml);
    expect(parsed.map((p) => p.collectionPath)).toEqual([
      ['Bookmarks Bar', 'Development', 'Runtime'],
      ['Bookmarks Bar', 'Development'],
      ['Bookmarks Bar'],
    ]);
    expect(parsed[0]!.collectionName).toBe('Runtime');
    expect(parsed[2]!.collectionPath).toEqual(['Bookmarks Bar']);
  });

  it('exports nested collections faithfully, excludes trashed bookmarks, and roundtrips paths', () => {
    const now = '2026-01-01T00:00:00.000Z';
    const collections: Collection[] = [
      {
        id: 'c-root',
        name: 'Bookmarks Bar',
        color: '#3b82f6',
        parentId: null,
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'c-dev',
        name: 'Development',
        color: '#10b981',
        parentId: 'c-root',
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'c-runtime',
        name: 'Runtime',
        color: '#f59e0b',
        parentId: 'c-dev',
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const makeBookmark = (overrides: Partial<Bookmark>): Bookmark => ({
      id: 'b-default',
      url: 'https://example.com',
      title: 'Example',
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
    });

    const bookmarks: Bookmark[] = [
      makeBookmark({
        id: 'b-deep',
        url: 'https://bun.sh',
        title: 'Bun',
        description: 'Fast runtime',
        tags: ['javascript'],
        faviconUrl: 'https://bun.sh/favicon.ico',
        collectionId: 'c-runtime',
      }),
      makeBookmark({
        id: 'b-dev',
        url: 'https://github.com',
        title: 'GitHub',
        collectionId: 'c-dev',
      }),
      makeBookmark({
        id: 'b-trashed',
        url: 'https://deleted.example',
        title: 'Deleted',
        collectionId: 'c-dev',
        deletedAt: now,
      }),
    ];

    const html = exportToNetscapeHtml(bookmarks, collections);
    expect(html).not.toContain('https://deleted.example');

    const reimported = parseNetscapeBookmarksHtml(html);
    expect(reimported.map((b) => b.url)).toEqual(['https://bun.sh', 'https://github.com']);
    expect(reimported[0]!.collectionPath).toEqual(['Bookmarks Bar', 'Development', 'Runtime']);
    expect(reimported[0]!.collectionName).toBe('Runtime');
    expect(reimported[0]!.description).toBe('Fast runtime');
    expect(reimported[0]!.faviconUrl).toBe('https://bun.sh/favicon.ico');
    expect(reimported[1]!.collectionPath).toEqual(['Bookmarks Bar', 'Development']);
  });

  it('parses Raindrop.io CSV exports with folder paths, tags, notes, and previews', () => {
    const csv = `id,title,note,excerpt,url,folder,tags,created,cover,favorite
1,"Bun Docs","Line one
Line two","Fast runtime",https://bun.sh/docs,"Bookmarks Bar / Development","runtime, js",2024-02-03T04:05:06.000Z,https://bun.sh/cover.png,true
2,No Folder,"","",https://example.org,,single,,,false
3,Bad Scheme,"","","javascript:alert(1)",Root,,,,
`;

    const parsed = parseRaindropCsv(csv);
    expect(parsed.length).toBe(2);
    expect(parsed[0]).toMatchObject({
      url: 'https://bun.sh/docs',
      title: 'Bun Docs',
      notes: 'Line one\nLine two',
      description: 'Fast runtime',
      collectionPath: ['Bookmarks Bar', 'Development'],
      collectionName: 'Development',
      tags: ['runtime', 'js'],
      previewImageUrl: 'https://bun.sh/cover.png',
      isFavorite: true,
      createdAt: '2024-02-03T04:05:06.000Z',
      source: 'raindrop',
    });
    expect(parsed[1]!.collectionPath).toBeUndefined();
  });

  it('parses Pocket HTML and CSV exports', () => {
    const html = `<ul>
      <li><a href="https://article.example/a" time_added="1700000000" tags="read,later">Article A</a></li>
      <li><a href="not-a-url" time_added="1700000000">Bad</a></li>
    </ul>`;
    const htmlItems = parsePocketHtml(html);
    expect(htmlItems.length).toBe(1);
    expect(htmlItems[0]).toMatchObject({
      url: 'https://article.example/a',
      title: 'Article A',
      tags: ['read', 'later'],
      source: 'pocket',
      createdAt: '2023-11-14T22:13:20.000Z',
    });

    const csv = `title,url,time_added,tags,status
"Pocket CSV","https://article.example/b","1700000000","read,archive","archive"
`;
    const csvItems = parsePocketCsv(csv);
    expect(csvItems.length).toBe(1);
    expect(csvItems[0]).toMatchObject({
      url: 'https://article.example/b',
      title: 'Pocket CSV',
      tags: ['read', 'archive'],
      isArchived: true,
      source: 'pocket',
    });
  });

  it('detects Chrome, Pocket, and Raindrop formats and parses via parseBookmarkFile', () => {
    const chromeHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p><DT><H3>Chrome Folder</H3><DL><p>
<DT><A HREF="https://chrome.example" ADD_DATE="1700000000">Chrome Link</A>
</DL><p></DL><p>`;

    expect(detectBookmarkFormat(chromeHtml, 'bookmarks_chrome.html')).toBe('chrome');
    const chromeParsed = parseBookmarkFile(chromeHtml, { fileName: 'bookmarks_chrome.html' });
    expect(chromeParsed.format).toBe('chrome');
    expect(chromeParsed.bookmarks[0]!.source).toBe('chrome');
    expect(chromeParsed.bookmarks[0]!.collectionPath).toEqual(['Chrome Folder']);

    const aliasParsed = parseChromeBookmarksHtml(chromeHtml);
    expect(aliasParsed[0]!.source).toBe('chrome');

    const pocketHtml = `<h1>Unread</h1><ul><li><a href="https://pocket.example" time_added="1700000000">Pocket</a></li></ul>`;
    expect(detectBookmarkFormat(pocketHtml)).toBe('pocket-html');

    const raindropCsv = `id,title,url,folder,tags,created\n1,RD,https://rd.example,Root / Sub,read,2024-01-01T00:00:00.000Z\n`;
    expect(detectBookmarkFormat(raindropCsv, 'raindrop.csv')).toBe('raindrop-csv');
    const raindropParsed = parseBookmarkFile(raindropCsv, { fileName: 'raindrop.csv' });
    expect(raindropParsed.format).toBe('raindrop-csv');
    expect(raindropParsed.bookmarks[0]!.collectionPath).toEqual(['Root', 'Sub']);
  });

  it('preserves empty nested subcollections in folderPaths when parsing HTML', () => {
    const now = new Date().toISOString();
    const collections: Collection[] = [
      { id: 'c-parent', name: 'Parent', color: '#fff', parentId: null, sortOrder: 0, createdAt: now, updatedAt: now },
      { id: 'c-empty', name: 'Empty Sub', color: '#fff', parentId: 'c-parent', sortOrder: 0, createdAt: now, updatedAt: now },
    ];
    const html = exportToNetscapeHtml([], collections);
    const parsed = parseBookmarkFile(html, { fileName: 'tessera_bookmarks.html' });
    expect(parsed.bookmarks).toEqual([]);
    expect(parsed.folderPaths).toEqual([['Parent'], ['Parent', 'Empty Sub']]);
  });
});
